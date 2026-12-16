const assert = require("node:assert/strict");
const { mkdtemp, writeFile, readFile, rename, unlink } = require("node:fs/promises");
const { rm } = require("node:fs/promises");
const { generateKeyPairSync, randomUUID, createHash, createPublicKey, verify } = require("node:crypto");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { recordDetach, pendingDetach, confirmDetach, authorizeReactivation, clearJournal, finishKeyCleanup } = require("./detach.cjs");
const { prepareReactivation, resumeReactivation } = require("./reactivate.cjs");
const { journalPath, quarantinedKey, assertCleanupState } = require("./shutdown-journal.cjs");

const missing = file => assert.rejects(readFile(file), { code: "ENOENT" });
function pair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { pem: privateKey.export({ type: "pkcs8", format: "pem" }), publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url") };
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "sto-journal-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = path.join(directory, "workstation-key.pem");
  const old = pair(), fresh = pair();
  await writeFile(keyFile, old.pem, { mode: 0o600 });
  const intent = { companyId: "test-company", deviceId: randomUUID(), shutdownId: randomUUID(), publicKey: old.publicKey };
  const pending = journalPath(directory, "detach");
  const completed = journalPath(directory, "completed");
  const marker = journalPath(directory, "reactivate");
  const staged = quarantinedKey(keyFile, intent.shutdownId);
  return { directory, keyFile, intent, old, fresh, pending, completed, marker, staged };
}

test("detach journal is idempotent and bound to the exact key and operation", async t => {
  const f = await fixture(t);
  await recordDetach(f.directory, f.intent, f.keyFile);
  await recordDetach(f.directory, f.intent, f.keyFile);
  assert.deepEqual(await pendingDetach(f.directory), f.intent);
  await assert.rejects(recordDetach(f.directory, { ...f.intent, shutdownId: randomUUID() }, f.keyFile), /Другая операция/);
  await assert.rejects(recordDetach(f.directory, { ...f.intent, publicKey: f.fresh.publicKey }, f.keyFile), /Ключ ПК/);
  assert.equal(await readFile(f.keyFile, "utf8"), f.old.pem);
});

test("lost detach response preserves key and journal; signed retry can complete", async t => {
  const f = await fixture(t);
  await recordDetach(f.directory, f.intent, f.keyFile);
  await assert.rejects(confirmDetach(f.intent, { keyFile: f.keyFile, request: async () => { throw new Error("lost reply"); } }), /lost reply/);
  assert.deepEqual(await pendingDetach(f.directory), f.intent);
  assert.equal(await readFile(f.keyFile, "utf8"), f.old.pem);
  await confirmDetach(f.intent, { keyFile: f.keyFile, request: async (_url, options) => {
    const h = options.headers;
    const payloadHash = createHash("sha256").update(options.body).digest("hex");
    assert.equal(h["x-sto-payload-hash"], payloadHash);
    assert.deepEqual(JSON.parse(options.body), { kind: "detach-finish", shutdownId: f.intent.shutdownId });
    assert.equal(h["x-sto-key"], f.intent.publicKey);
    const message = JSON.stringify(["autoremhubsto/desktop-sync/v1", f.intent.companyId, f.intent.deviceId, Number(h["x-sto-at"]), payloadHash]);
    const publicKey = createPublicKey({ key: Buffer.from(h["x-sto-key"], "base64url"), format: "der", type: "spki" });
    assert.equal(verify(null, Buffer.from(message), publicKey, Buffer.from(h["x-sto-proof"], "base64url")), true);
    return { ok: true, json: async () => ({ mode: "detached", shutdownId: f.intent.shutdownId }) };
  } });
  await clearJournal(f.directory, f.keyFile);
  await missing(f.keyFile);
  await missing(f.pending);
  await missing(f.completed);
});

test("restart after server confirmation and after key deletion completes the journal", async t => {
  const f = await fixture(t);
  await recordDetach(f.directory, f.intent, f.keyFile);
  await rename(f.pending, f.completed);
  await finishKeyCleanup(f.directory, f.keyFile);
  await missing(f.keyFile);
  await missing(f.completed);
  await writeFile(f.completed, JSON.stringify(f.intent)); // crash after key deletion
  await finishKeyCleanup(f.directory, f.keyFile);
  await finishKeyCleanup(f.directory, f.keyFile);
  await missing(f.completed);
});

test("stale completed journal cannot delete a new key", async t => {
  const f = await fixture(t);
  await writeFile(f.completed, JSON.stringify(f.intent));
  await writeFile(f.keyFile, f.fresh.pem);
  await finishKeyCleanup(f.directory, f.keyFile);
  assert.equal(await readFile(f.keyFile, "utf8"), f.fresh.pem);
  await missing(f.completed);
});

test("interruption after key quarantine preserves a newly generated live key", async t => {
  const f = await fixture(t);
  await writeFile(f.completed, JSON.stringify(f.intent));
  await rename(f.keyFile, f.staged);
  await writeFile(f.keyFile, f.fresh.pem);
  await finishKeyCleanup(f.directory, f.keyFile);
  assert.equal(await readFile(f.keyFile, "utf8"), f.fresh.pem);
  await missing(f.staged);
  await missing(f.completed);
});

test("different key accidentally quarantined is restored without overwriting", async t => {
  const f = await fixture(t);
  await writeFile(f.completed, JSON.stringify(f.intent));
  await writeFile(f.keyFile, f.fresh.pem);
  await rename(f.keyFile, f.staged);
  await finishKeyCleanup(f.directory, f.keyFile);
  assert.equal(await readFile(f.keyFile, "utf8"), f.fresh.pem);
  await missing(f.staged);
  await missing(f.completed);
});

test("different quarantined and live keys are both preserved on ambiguity", async t => {
  const f = await fixture(t);
  const third = pair();
  await writeFile(f.completed, JSON.stringify(f.intent));
  await writeFile(f.staged, f.fresh.pem);
  await writeFile(f.keyFile, third.pem);
  await assert.rejects(finishKeyCleanup(f.directory, f.keyFile), /разные ключи/);
  assert.equal(await readFile(f.keyFile, "utf8"), third.pem);
  assert.equal(await readFile(f.staged, "utf8"), f.fresh.pem);
  assert.deepEqual(JSON.parse(await readFile(f.completed, "utf8")), f.intent);
});

test("reactivation resumes after interrupted local cluster cleanup", async t => {
  const f = await fixture(t);
  const failure = { keyFile: f.keyFile, removeCluster: async () => { throw new Error("interrupted"); } };
  await assert.rejects(prepareReactivation(f.directory, f.directory, f.intent, failure), /interrupted/);
  assert.deepEqual(JSON.parse(await readFile(f.marker, "utf8")), f.intent);
  assert.equal(await readFile(f.keyFile, "utf8"), f.old.pem);
  let removed = 0;
  const options = { keyFile: f.keyFile, removeCluster: async () => { removed++; } };
  await resumeReactivation(f.directory, f.directory, options);
  await resumeReactivation(f.directory, f.directory, options);
  assert.equal(removed, 1);
  await missing(f.marker);
  await missing(f.keyFile);
});

test("reactivation retry after key deletion leaves new key untouched", async t => {
  const f = await fixture(t);
  await writeFile(f.marker, JSON.stringify(f.intent));
  await unlink(f.keyFile);
  await writeFile(f.keyFile, f.fresh.pem);
  await resumeReactivation(f.directory, f.directory, { keyFile: f.keyFile, removeCluster: async () => {} });
  assert.equal(await readFile(f.keyFile, "utf8"), f.fresh.pem);
  await missing(f.marker);
});

test("conflicting or legacy journals fail closed before destructive cleanup", async t => {
  const f = await fixture(t);
  await writeFile(f.pending, JSON.stringify(f.intent));
  await writeFile(f.marker, JSON.stringify(f.intent));
  await assert.rejects(assertCleanupState(f.directory), /конфликтующие журналы/);
  await assert.rejects(resumeReactivation(f.directory, f.directory, { keyFile: f.keyFile, removeCluster: async () => assert.fail("must not delete") }), /конфликтующие журналы/);
  await unlink(f.pending);
  await writeFile(f.marker, "server-authorized-v2");
  await assert.rejects(resumeReactivation(f.directory, f.directory, { keyFile: f.keyFile, removeCluster: async () => assert.fail("must not delete") }));
  assert.equal(await readFile(f.keyFile, "utf8"), f.old.pem);
});

test("reactivation authorization rejects a changed key or wrong server reply", async t => {
  const f = await fixture(t);
  await assert.rejects(authorizeReactivation(f.intent, { keyFile: f.keyFile, request: async () => ({
    ok: true, json: async () => ({ mode: "reactivation-authorized", shutdownId: randomUUID() }),
  }) }), /Некорректное подтверждение/);
  await writeFile(f.keyFile, f.fresh.pem);
  await assert.rejects(authorizeReactivation(f.intent, { keyFile: f.keyFile, request: async () => assert.fail("must not sign a different key") }), /Ключ ПК/);
  assert.equal(await readFile(f.keyFile, "utf8"), f.fresh.pem);
});

test("duplicate copies of the retired key are removed during recovery", async t => {
  const f = await fixture(t);
  await writeFile(f.completed, JSON.stringify(f.intent));
  await writeFile(f.staged, f.old.pem);
  await finishKeyCleanup(f.directory, f.keyFile);
  await missing(f.staged);
  await missing(f.keyFile);
  await missing(f.completed);
});
