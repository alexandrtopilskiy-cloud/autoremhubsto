const { readFile, open, unlink, rename, rm } = require("node:fs/promises");
const { createPrivateKey, createPublicKey, createHash, sign } = require("node:crypto");
const { homedir } = require("node:os");
const path = require("node:path");

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validate(intent) {
  if (!intent || typeof intent.companyId !== "string" || !intent.companyId ||
      !uuid.test(intent.deviceId) || !uuid.test(intent.shutdownId)) throw new Error("Некорректная операция отвязки.");
  return { companyId: intent.companyId, deviceId: intent.deviceId, shutdownId: intent.shutdownId };
}
const journal = directory => path.join(directory, "detach-pending.json");
const completed = directory => path.join(directory, "detach-completed.json");
async function finishKeyCleanup(directory) {
  try { validate(JSON.parse(await readFile(completed(directory), "utf8"))); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  await rm(path.join(homedir(), ".autoremhubsto", "workstation-key.pem"), { force: true });
  await unlink(completed(directory));
}
async function pendingDetach(directory) {
  try { return validate(JSON.parse(await readFile(journal(directory), "utf8"))); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function recordDetach(directory, intent) {
  const value = validate(intent);
  const existing = await pendingDetach(directory);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(value)) throw new Error("Другая операция отвязки уже выполняется.");
    return;
  }
  const temp = journal(directory) + ".tmp";
  const file = await open(temp, "w", 0o600);
  try { await file.writeFile(JSON.stringify(value)); await file.sync(); }
  finally { await file.close(); }
  await rename(temp, journal(directory));
}
async function signedShutdownOperation(intent, kind, expectedMode) {
  const { companyId, deviceId, shutdownId } = validate(intent);
  const key = createPrivateKey(await readFile(path.join(homedir(), ".autoremhubsto", "workstation-key.pem")));
  const payload = JSON.stringify({ kind, shutdownId });
  const payloadHash = createHash("sha256").update(payload).digest("hex");
  const at = Date.now();
  const message = JSON.stringify(["autoremhubsto/desktop-sync/v1", companyId, deviceId, at, payloadHash]);
  const response = await fetch("https://sto.autoremhub.ru/api/offline/workstation/sync", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
    headers: { "Content-Type": "application/json", "x-sto-company": companyId, "x-sto-device": deviceId,
      "x-sto-at": String(at), "x-sto-key": createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url"),
      "x-sto-proof": sign(null, Buffer.from(message), key).toString("base64url"), "x-sto-payload-hash": payloadHash },
    body: payload,
  });
  if (!response.ok) throw new Error("Сервер не разрешил операцию (" + response.status + ").");
  const reply = await response.json();
  if (reply.mode !== expectedMode || reply.shutdownId !== shutdownId) throw new Error("Некорректное подтверждение операции.");
}
const confirmDetach = intent => signedShutdownOperation(intent, "detach-finish", "detached");
const authorizeReactivation = intent => signedShutdownOperation(intent, "reactivate-ready", "reactivation-authorized");
async function clearJournal(directory) {
  await rename(journal(directory), completed(directory));
  await finishKeyCleanup(directory);
}
module.exports = { pendingDetach, recordDetach, confirmDetach, authorizeReactivation, clearJournal, finishKeyCleanup };
