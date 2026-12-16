const { access, readFile, open, rename, unlink, link } = require("node:fs/promises");
const { createPrivateKey, createPublicKey } = require("node:crypto");
const path = require("node:path");

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyPattern = /^[A-Za-z0-9_-]{59}$/;
const files = {
  detach: "detach-pending.json", completed: "detach-completed.json", reactivate: "reactivate-pending.json",
};
const journalPath = (directory, kind) => path.join(directory, files[kind]);
const quarantinedKey = (keyFile, shutdownId) => keyFile + ".retired-" + shutdownId;

function validateIntent(intent) {
  if (!intent || typeof intent.companyId !== "string" || !intent.companyId ||
      typeof intent.deviceId !== "string" || !uuid.test(intent.deviceId) ||
      typeof intent.shutdownId !== "string" || !uuid.test(intent.shutdownId) ||
      typeof intent.publicKey !== "string" || !keyPattern.test(intent.publicKey)) {
    throw new Error("Некорректный журнал отключения или отсутствует прежний ключ.");
  }
  return { companyId: intent.companyId, deviceId: intent.deviceId, shutdownId: intent.shutdownId, publicKey: intent.publicKey };
}

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

async function assertCleanupState(directory) {
  const present = [];
  for (const kind of Object.keys(files)) {
    if (await exists(journalPath(directory, kind))) present.push(kind);
  }
  if (present.length > 1) throw new Error("Обнаружены конфликтующие журналы отключения. Очистка запрещена.");
  return present[0];
}

async function readIntent(file) {
  try { return validateIntent(JSON.parse(await readFile(file, "utf8"))); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function writeIntent(file, intent) {
  const value = validateIntent(intent);
  const existing = await readIntent(file);
  if (existing) {
    if (JSON.stringify(value) !== JSON.stringify(existing)) throw new Error("Другая операция отключения уже выполняется.");
    return;
  }
  const temp = file + ".tmp";
  const handle = await open(temp, "w", 0o600);
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
  finally { await handle.close(); }
  await rename(temp, file);
}

function keyIdentity(key) {
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Некорректный ключ резервного ПК.");
  return createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url");
}

async function readKey(file) {
  try { return createPrivateKey(await readFile(file)); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function assertKeyFile(keyFile) {
  if (typeof keyFile !== "string" || !path.isAbsolute(keyFile) || path.basename(keyFile) !== "workstation-key.pem") {
    throw new Error("Не задана папка ключа резервного ПК.");
  }
}

async function assertIntentKey(intent, keyFile) {
  assertKeyFile(keyFile);
  const { publicKey } = validateIntent(intent);
  const key = await readKey(keyFile);
  if (!key || keyIdentity(key) !== publicKey) throw new Error("Ключ ПК не соответствует журналу отключения.");
  return key;
}

// A completed journal may survive key rotation. Never remove a different key.
// Rename first so an interruption cannot turn a retry into deletion of a new key.
async function removeRetiredKey(intent, keyFile) {
  assertKeyFile(keyFile);
  const { publicKey, shutdownId } = validateIntent(intent);
  const staged = quarantinedKey(keyFile, shutdownId);
  // Ordinarily one pass is enough. A duplicated retired key in both paths
  // requires a second pass; do not loop forever if another process recreates it.
  for (let attempt = 0; attempt < 2; attempt++) {
    let moved = await readKey(staged);
    if (!moved) {
      const current = await readKey(keyFile);
      if (!current || keyIdentity(current) !== publicKey) return;
      await rename(keyFile, staged);
      moved = await readKey(staged);
      if (!moved) throw new Error("Не найден ключ, подготовленный к удалению.");
    }
    const movedIdentity = keyIdentity(moved);
    if (movedIdentity !== publicKey) {
      // A replacement appeared during rename. Restore only without overwriting;
      // if two different newer keys exist, keep both and require inspection.
      try { await link(staged, keyFile); }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const current = await readKey(keyFile);
        if (!current || keyIdentity(current) !== movedIdentity) {
          throw new Error("Обнаружены разные ключи ПК. Очистка запрещена.");
        }
      }
      await unlink(staged);
      return;
    }
    await unlink(staged);
  }
  const current = await readKey(keyFile);
  if (current && keyIdentity(current) === publicKey) throw new Error("Удалённый ключ появился повторно. Очистка не завершена.");
}

module.exports = { journalPath, quarantinedKey, validateIntent, assertCleanupState,
  readIntent, writeIntent, keyIdentity, assertKeyFile, assertIntentKey, removeRetiredKey };
