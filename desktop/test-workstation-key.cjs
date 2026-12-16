const assert = require("node:assert/strict");
const { mkdtemp, mkdir, writeFile, readFile, readdir, unlink, rm } = require("node:fs/promises");
const { generateKeyPairSync, createPublicKey, randomUUID } = require("node:crypto");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { keyFileFor, scopeFileFor, prepareKeyScope, cleanupKeyStaging, loadWorkstationKey } = require("./workstation-key.cjs");
const { journalPath, removeRetiredKey } = require("./shutdown-journal.cjs");

const identity = key => createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url");
const missing = file => assert.rejects(readFile(file), { code: "ENOENT" });
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "sto-keys-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const publicKey = identity(privateKey);
  const legacyKeyFile = path.join(root, "legacy.pem");
  await writeFile(legacyKeyFile, pem);
  const options = { legacyKeyFile };
  const make = async (name, existing = false) => {
    const directory = path.join(root, name);
    await mkdir(directory);
    if (existing) {
      await mkdir(path.join(directory, "postgres"));
      await writeFile(path.join(directory, "postgres", "PG_VERSION"), "16");
    }
    return directory;
  };
  const intent = { companyId: "test-company", deviceId: randomUUID(), shutdownId: randomUUID(), publicKey };
  return { root, make, options, legacyKeyFile, pem, publicKey, intent };
}

test("new installations ignore the shared legacy key and create separate keys", async t => {
  const f = await fixture(t);
  const a = await f.make("a"), b = await f.make("b");
  const ka = await prepareKeyScope(a, f.options), kb = await prepareKeyScope(b, f.options);
  assert.equal(ka, keyFileFor(a));
  assert.equal(kb, keyFileFor(b));
  assert.equal(await loadWorkstationKey(ka, false), null);
  const one = identity(await loadWorkstationKey(ka, true));
  const two = identity(await loadWorkstationKey(kb, true));
  assert.notEqual(one, two);
  assert.notEqual(one, f.publicKey);
  assert.notEqual(two, f.publicKey);
  assert.equal(await readFile(f.legacyKeyFile, "utf8"), f.pem);
  await removeRetiredKey({ ...f.intent, publicKey: one }, ka);
  await missing(ka);
  assert.equal(identity(await loadWorkstationKey(kb, false)), two);
});

test("existing cabinet migrates its legacy key without changing the original", async t => {
  const f = await fixture(t);
  const a = await f.make("a", true);
  const keyFile = await prepareKeyScope(a, f.options);
  assert.equal(identity(await loadWorkstationKey(keyFile, false)), f.publicKey);
  assert.equal(await readFile(f.legacyKeyFile, "utf8"), f.pem);
  assert.equal(await prepareKeyScope(a, f.options), keyFile);
  assert.equal(identity(await loadWorkstationKey(keyFile, false)), f.publicKey);
});

test("scope marker prevents reimporting a retired legacy key", async t => {
  const f = await fixture(t);
  const a = await f.make("a", true);
  const keyFile = await prepareKeyScope(a, f.options);
  await removeRetiredKey(f.intent, keyFile);
  await missing(keyFile);
  await prepareKeyScope(a, f.options);
  assert.equal(await loadWorkstationKey(keyFile, false), null);
  assert.notEqual(identity(await loadWorkstationKey(keyFile, true)), f.publicKey);
  assert.equal(await readFile(f.legacyKeyFile, "utf8"), f.pem);
});

test("pending detach imports only its exact legacy key", async t => {
  const f = await fixture(t);
  const a = await f.make("a");
  await writeFile(journalPath(a, "detach"), JSON.stringify(f.intent));
  const keyFile = await prepareKeyScope(a, f.options);
  assert.equal(identity(await loadWorkstationKey(keyFile, false)), f.publicKey);
  const b = await f.make("b");
  const other = identity(generateKeyPairSync("ed25519").privateKey);
  await writeFile(journalPath(b, "detach"), JSON.stringify({ ...f.intent, publicKey: other }));
  await assert.rejects(prepareKeyScope(b, f.options), /Не найден прежний ключ/);
  await missing(keyFileFor(b));
  await missing(scopeFileFor(b));
  assert.equal(await readFile(f.legacyKeyFile, "utf8"), f.pem);
});

test("confirmed detach/reactivation do not import a retired legacy key", async t => {
  const f = await fixture(t);
  for (const kind of ["completed", "reactivate"]) {
    const a = await f.make(kind, true);
    await writeFile(journalPath(a, kind), JSON.stringify(f.intent));
    const keyFile = await prepareKeyScope(a, f.options);
    await missing(keyFile);
    assert.equal(await loadWorkstationKey(keyFile, false), null);
  }
  assert.equal(await readFile(f.legacyKeyFile, "utf8"), f.pem);
});

test("concurrent first pairing calls publish exactly one complete key", async t => {
  const f = await fixture(t);
  const a = await f.make("a");
  const keyFile = await prepareKeyScope(a, f.options);
  const keys = await Promise.all(Array.from({ length: 10 }, () => loadWorkstationKey(keyFile, true)));
  assert.equal(new Set(keys.map(identity)).size, 1);
  assert.equal(identity(await loadWorkstationKey(keyFile, false)), identity(keys[0]));
  assert.deepEqual((await readdir(a)).sort(), ["workstation-key.pem", "workstation-key.scope"]);
});

test("interrupted key staging is discarded, never used as a private key", async t => {
  const f = await fixture(t);
  const a = await f.make("a");
  const keyFile = await prepareKeyScope(a, f.options);
  const partial = keyFile + ".creating-" + randomUUID();
  await writeFile(partial, "partial PEM");
  await cleanupKeyStaging(a);
  await missing(partial);
  assert.equal(await loadWorkstationKey(keyFile, false), null);
  assert.ok(identity(await loadWorkstationKey(keyFile, true)));
});

test("published key survives restart with an orphaned staging copy", async t => {
  const f = await fixture(t);
  const a = await f.make("a");
  const keyFile = await prepareKeyScope(a, f.options);
  const old = identity(await loadWorkstationKey(keyFile, true));
  const orphan = keyFile + ".creating-" + randomUUID();
  await writeFile(orphan, await readFile(keyFile));
  await prepareKeyScope(a, f.options);
  assert.equal(identity(await loadWorkstationKey(keyFile, false)), old);
  await missing(orphan);
});

test("interruption between migration and scope marker keeps the installed key", async t => {
  const f = await fixture(t);
  const a = await f.make("a", true);
  await writeFile(keyFileFor(a), f.pem);
  await writeFile(f.legacyKeyFile, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
  const keyFile = await prepareKeyScope(a, f.options);
  assert.equal(identity(await loadWorkstationKey(keyFile, false)), f.publicKey);
});

test("corrupt key or scope marker is never overwritten by pairing", async t => {
  const f = await fixture(t);
  const a = await f.make("a");
  const keyFile = await prepareKeyScope(a, f.options);
  await writeFile(keyFile, "damaged");
  await assert.rejects(loadWorkstationKey(keyFile, true));
  assert.equal(await readFile(keyFile, "utf8"), "damaged");
  await unlink(keyFile);
  await writeFile(scopeFileFor(a), "unknown version");
  await assert.rejects(prepareKeyScope(a, f.options), /Некорректный журнал/);
  await assert.rejects(loadWorkstationKey(keyFile, true), /Не подтверждено/);
  await missing(keyFile);
});

test("key file cannot be created without explicit scope", async t => {
  const f = await fixture(t);
  const a = await f.make("a");
  await assert.rejects(loadWorkstationKey(keyFileFor(a), true), /Не подтверждено/);
  await missing(keyFileFor(a));
});

test("reactivation cannot remove a cluster without an explicit key path", async t => {
  const f = await fixture(t);
  const a = await f.make("a");
  await writeFile(journalPath(a, "reactivate"), JSON.stringify(f.intent));
  const { resumeReactivation } = require("./reactivate.cjs");
  await assert.rejects(resumeReactivation(a, a, { removeCluster: async () => assert.fail("must not delete") }), /Не задана папка/);
  assert.deepEqual(JSON.parse(await readFile(journalPath(a, "reactivate"), "utf8")), f.intent);
});
