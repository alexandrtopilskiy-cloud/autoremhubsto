const { open, link, unlink, readFile, readdir, access, mkdir } = require("node:fs/promises");
const { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } = require("node:crypto");
const { homedir } = require("node:os");
const path = require("node:path");
const { assertCleanupState, journalPath, readIntent } = require("./shutdown-journal.cjs");

const keyFileFor = directory => path.join(directory, "workstation-key.pem");
const scopeFileFor = directory => path.join(directory, "workstation-key.scope");
const legacyKeyFileFor = () => path.join(homedir(), ".autoremhubsto", "workstation-key.pem");
const scopeVersion = "scoped-key-v1";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readOptional(file) {
  try { return await readFile(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}
function parseKey(bytes) {
  const key = createPrivateKey(bytes);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Некорректный ключ резервного ПК.");
  return key;
}
const publicIdentity = key => createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url");

// Publish fully written and synced bytes atomically, without replacing an
// existing file. Same-directory hard links work on the Windows NTFS volume.
async function publishExclusive(file, bytes) {
  const temp = file + ".creating-" + randomUUID();
  const handle = await open(temp, "wx", 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    try { await link(temp, file); return true; }
    catch (error) { if (error.code === "EEXIST") return false; throw error; }
  } finally { await unlink(temp); }
}

// Only before starting the local server, or after it has stopped. A staged
// file was never used for signing unless the complete key was also published.
async function cleanupKeyStaging(directory) {
  const prefixes = [keyFileFor(directory), scopeFileFor(directory)].map(file => path.basename(file) + ".creating-");
  for (const name of await readdir(directory)) {
    if (prefixes.some(prefix => name.startsWith(prefix) && uuid.test(name.slice(prefix.length)))) {
      try { await unlink(path.join(directory, name)); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  }
}

async function prepareKeyScope(directory, { legacyKeyFile = legacyKeyFileFor() } = {}) {
  const keyFile = keyFileFor(directory);
  const scopeFile = scopeFileFor(directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const active = await assertCleanupState(directory);
  await cleanupKeyStaging(directory);
  const scope = await readOptional(scopeFile);
  if (scope) {
    if (scope.toString("utf8") !== scopeVersion) throw new Error("Некорректный журнал расположения ключа ПК.");
    return keyFile;
  }
  const scoped = await readOptional(keyFile);
  if (scoped) parseKey(scoped);
  if (active) {
    const intent = await readIntent(journalPath(directory, active));
    if (!intent) throw new Error("Журнал отключения исчез.");
    // Only unfinished detach still needs the old signing key. Completed
    // detach/reactivation must never import a legacy key already retired.
    if (active === "detach") {
      const bytes = scoped ?? await readOptional(legacyKeyFile);
      if (!bytes || publicIdentity(parseKey(bytes)) !== intent.publicKey) {
        throw new Error("Не найден прежний ключ для завершения отвязки. База сохранена.");
      }
      if (!scoped) {
        await publishExclusive(keyFile, bytes);
        const installed = await readOptional(keyFile);
        if (!installed || publicIdentity(parseKey(installed)) !== intent.publicKey) throw new Error("Ключ отвязки изменился.");
      }
    }
  } else if (!scoped && await exists(path.join(directory, "postgres", "PG_VERSION"))) {
    // Older versions stored the key per OS user, not per installation.
    // Preserve an existing cabinet without network or forced re-pairing.
    const bytes = await readOptional(legacyKeyFile);
    if (bytes) {
      parseKey(bytes);
      await publishExclusive(keyFile, bytes);
      const installed = await readOptional(keyFile);
      if (!installed || publicIdentity(parseKey(installed)) !== publicIdentity(parseKey(bytes))) {
        throw new Error("Ключ ПК изменился во время переноса.");
      }
    }
  }
  await publishExclusive(scopeFile, scopeVersion);
  if ((await readOptional(scopeFile))?.toString("utf8") !== scopeVersion) throw new Error("Не удалось подтвердить расположение ключа ПК.");
  return keyFile;
}

async function loadWorkstationKey(keyFile, pairing) {
  if (typeof keyFile !== "string" || !path.isAbsolute(keyFile) || path.basename(keyFile) !== "workstation-key.pem") {
    throw new Error("Не задана папка ключа резервного ПК.");
  }
  if ((await readOptional(scopeFileFor(path.dirname(keyFile))))?.toString("utf8") !== scopeVersion) {
    throw new Error("Не подтверждено расположение ключа резервного ПК.");
  }
  const current = await readOptional(keyFile);
  if (current) return parseKey(current);
  if (!pairing) return null;
  const { privateKey } = generateKeyPairSync("ed25519");
  await publishExclusive(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }));
  const saved = await readOptional(keyFile);
  if (!saved) throw new Error("Ключ резервного ПК не сохранён.");
  return parseKey(saved);
}

module.exports = { keyFileFor, scopeFileFor, prepareKeyScope, cleanupKeyStaging, loadWorkstationKey };
