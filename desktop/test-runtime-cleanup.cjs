const assert = require("node:assert/strict");
const { mkdtemp, mkdir, writeFile, readFile, readdir, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { removeDetachedCluster } = require("./runtime.cjs");

async function fixture(t) {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), "sto-cleanup-"));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const make = async name => {
    const dir = path.join(dataDirectory, name);
    await mkdir(dir);
    await writeFile(path.join(dir, "PG_VERSION"), "16");
    return dir;
  };
  await writeFile(path.join(dataDirectory, "keep.txt"), "keep");
  return { dataDirectory, directory: dataDirectory, make };
}

test("stopped cluster is removed and cleanup is idempotent", async t => {
  const f = await fixture(t);
  const cluster = await f.make("postgres");
  let calls = 0;
  const stopped = async (_exe, args) => {
    calls++;
    assert.deepEqual(args, ["-D", cluster, "status"]);
    throw Object.assign(new Error("not running"), { code: 3 });
  };
  await removeDetachedCluster(f, stopped);
  await removeDetachedCluster(f, stopped);
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(f.dataDirectory), ["keep.txt"]);
});

test("a running cluster cannot be deleted", async t => {
  const f = await fixture(t);
  const cluster = await f.make("postgres");
  await assert.rejects(removeDetachedCluster(f, async () => ({ stdout: "running" })), /Очистка запрещена/);
  assert.equal(await readFile(path.join(cluster, "PG_VERSION"), "utf8"), "16");
});

test("unexpected pg_ctl failure cannot authorize deletion", async t => {
  const f = await fixture(t);
  const cluster = await f.make("postgres");
  const error = Object.assign(new Error("status failed"), { code: 4 });
  await assert.rejects(removeDetachedCluster(f, async () => { throw error; }), error);
  assert.equal(await readFile(path.join(cluster, "PG_VERSION"), "utf8"), "16");
});

test("interrupted recursive deletion resumes without pg_ctl or a complete cluster", async t => {
  const f = await fixture(t);
  const tombstone = await f.make("postgres-removing");
  await rm(path.join(tombstone, "PG_VERSION"));
  await writeFile(path.join(tombstone, "remaining"), "partial");
  await removeDetachedCluster(f, async () => { assert.fail("pg_ctl must not inspect a partially deleted cluster"); });
  assert.deepEqual(await readdir(f.dataDirectory), ["keep.txt"]);
});

test("two clusters are ambiguous and neither is deleted", async t => {
  const f = await fixture(t);
  const cluster = await f.make("postgres");
  const tombstone = await f.make("postgres-removing");
  await assert.rejects(removeDetachedCluster(f, async () => { assert.fail("ambiguous state"); }), /две локальные базы/);
  for (const dir of [cluster, tombstone]) assert.equal(await readFile(path.join(dir, "PG_VERSION"), "utf8"), "16");
});
