const { unlink, rename } = require("node:fs/promises");
const { createHash, sign } = require("node:crypto");
const { journalPath, defaultKeyFile, validateIntent, assertCleanupState, readIntent, writeIntent,
  assertIntentKey, removeRetiredKey } = require("./shutdown-journal.cjs");

async function finishKeyCleanup(directory, keyFile = defaultKeyFile()) {
  if (await assertCleanupState(directory) !== "completed") return;
  const file = journalPath(directory, "completed");
  const intent = await readIntent(file);
  if (!intent) throw new Error("Журнал завершённой отвязки исчез.");
  await removeRetiredKey(intent, keyFile);
  await unlink(file);
}
async function pendingDetach(directory) {
  return readIntent(journalPath(directory, "detach"));
}
async function recordDetach(directory, intent, keyFile = defaultKeyFile()) {
  const active = await assertCleanupState(directory);
  if (active && active !== "detach") throw new Error("Другая операция отключения уже выполняется.");
  await assertIntentKey(intent, keyFile);
  await writeIntent(journalPath(directory, "detach"), intent);
}
async function signedShutdownOperation(intent, kind, expectedMode, { keyFile = defaultKeyFile(), request = fetch } = {}) {
  const { companyId, deviceId, shutdownId, publicKey } = validateIntent(intent);
  const key = await assertIntentKey(intent, keyFile);
  const payload = JSON.stringify({ kind, shutdownId });
  const payloadHash = createHash("sha256").update(payload).digest("hex");
  const at = Date.now();
  const message = JSON.stringify(["autoremhubsto/desktop-sync/v1", companyId, deviceId, at, payloadHash]);
  const response = await request("https://sto.autoremhub.ru/api/offline/workstation/sync", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
    headers: { "Content-Type": "application/json", "x-sto-company": companyId, "x-sto-device": deviceId,
      "x-sto-at": String(at), "x-sto-key": publicKey,
      "x-sto-proof": sign(null, Buffer.from(message), key).toString("base64url"), "x-sto-payload-hash": payloadHash },
    body: payload,
  });
  if (!response.ok) throw new Error("Сервер не разрешил операцию (" + response.status + ").");
  const reply = await response.json();
  if (reply.mode !== expectedMode || reply.shutdownId !== shutdownId) throw new Error("Некорректное подтверждение операции.");
}
const confirmDetach = (intent, options) => signedShutdownOperation(intent, "detach-finish", "detached", options);
const authorizeReactivation = (intent, options) => signedShutdownOperation(intent, "reactivate-ready", "reactivation-authorized", options);
async function clearJournal(directory, keyFile = defaultKeyFile()) {
  if (await assertCleanupState(directory) !== "detach") throw new Error("Нет единственного журнала отвязки.");
  if (!await pendingDetach(directory)) throw new Error("Журнал отвязки исчез.");
  await rename(journalPath(directory, "detach"), journalPath(directory, "completed"));
  await finishKeyCleanup(directory, keyFile);
}
module.exports = { pendingDetach, recordDetach, confirmDetach, authorizeReactivation, clearJournal, finishKeyCleanup };
