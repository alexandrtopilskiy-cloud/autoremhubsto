const assert = require("node:assert/strict");
const path = require("node:path");
const { packageVersion } = require("./stage-version.cjs");

async function main() {
  const [, , directory, dataDirectory] = process.argv;
  const installed = path.join(directory, "desktop");
  const { startCabinet } = require(path.join(installed, "runtime.cjs"));
  const { nextView, reachable, connectionMonitor, indicator } = require(path.join(installed, "navigation.cjs"));
  const { version, displayVersion } = require(path.join(installed, "package.json"));
  const { config } = require(path.join(directory, "app/.next/required-server-files.json"));
  assert.deepEqual({ version, displayVersion }, packageVersion(config.env.NEXT_PUBLIC_APP_VERSION));
  assert.equal(nextView({ mode: "setup", local: false }), "stay");
  assert.equal(nextView({ mode: "offline", previous: "waiting", local: false }), "local");
  assert.equal(nextView({ mode: "online", previous: "offline", local: true }), "cloud");
  assert.equal(nextView({ mode: "online", previous: "offline", local: true, manual: true }), "refresh");
  const observe = connectionMonitor();
  assert.equal(observe(false).disconnected, false);
  assert.equal(observe(true).disconnected, false);
  observe(false);
  const lost = observe(false);
  for (const mode of ["online", "waiting", "setup", "error"]) {
    assert.equal(nextView({ mode, local: false, ...lost }), "local");
  }
  assert.equal(nextView({ mode: "waiting", local: false }), "local");
  assert.equal(nextView({ mode: "waiting", local: false, webAvailable: true }), "stay");
  assert.equal(nextView({ mode: "online", local: true, ...lost }), "stay");
  assert.equal(nextView({ mode: "online", local: true, ...observe(true) }), "cloud");
  assert.equal(nextView({ mode: "offline", previous: "waiting", local: true }), "refresh");
  assert.equal(await reachable("https://example.test", async () => Response.json({ readOnly: true }, { status: 401 })), true);
  assert.equal(await reachable("https://example.test", async () => { throw new Error("Offline"); }), false);
  const online = { mode: "online", webAvailable: true, ready: true };
  assert.equal(indicator(online).state, "Онлайн · Базы синхронизированы");
  assert.match(indicator({ ...online, mode: "waiting" }).state, /Сверка не завершена/);
  assert.equal(indicator({ ...online, mode: "error" }).tone, "red");
  assert.match(indicator({ ...online, mode: "conflict" }).state, /Требуется решение мастера/);
  assert.equal(indicator({ ...online, disconnected: true }).tone, "amber");
  assert.match(indicator({ ...online, mode: "offline", local: true }).state, /Запись на этом ПК/);
  console.log("Installed Windows and web version:", displayVersion);
  for (let launch = 0; launch < 2; launch++) {
    const cabinet = await startCabinet({ directory, dataDirectory, nodeEnv: process.platform === "win32" ? { ELECTRON_RUN_AS_NODE: "1" } : {} });
    try {
      assert.equal((await fetch(cabinet.origin + "/login")).status, 403);
      const open = await fetch(cabinet.loginUrl, { redirect: "manual" });
      assert.equal(open.status, 303);
      assert.equal(open.headers.get("location"), "/local-setup");
      const cookie = open.headers.get("set-cookie").split(";")[0];
      const login = await fetch(cabinet.origin + "/login", { headers: { Cookie: cookie } });
      assert.equal(login.status, 200);
      const html = await login.text();
      assert.match(html, /Настроить офлайн-кабинет/);
      assert.match(html, /silver-workspace/);
      assert.match(html, /workspace-logo.gif/);
      const logo = await fetch(cabinet.origin + "/brand/workspace-logo.gif", { headers: { Cookie: cookie } });
      assert.equal(logo.status, 200);
      await logo.body.cancel();
      const setup = await fetch(cabinet.origin + "/local-setup", { headers: { Cookie: cookie } });
      assert.equal(setup.status, 200);
      const form = await setup.text();
      assert.match(form, /Код привязки с сайта/);
      assert.match(form, /Код загрузки снимка/);
      assert.match(form, /Загрузить снимок/);
      assert.ok(form.indexOf('name="pairingCode"') < form.indexOf('name="code"'));
    } finally {
      await cabinet.stop();
    }
  }
  if (process.platform === "win32") {
    const { spawnSync } = require("node:child_process");
    const fs = require("node:fs");
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = path.join(__dirname, "ui-smoke-result.txt");
    fs.rmSync(result, { force: true });
    const check = spawnSync(process.execPath, [
      path.join(__dirname, "ui-smoke.js"), "--smoke-app=" + directory, "--offline-data=" + path.dirname(dataDirectory),
    ], { env, timeout: 110_000, stdio: "inherit" });
    if (check.error) throw check.error;
    assert.equal(fs.existsSync(result) ? fs.readFileSync(result, "utf8") : "No UI result", "OK");
    assert.equal(check.status, 0);
    console.log("Window, status strip, setup fields and simulated site outage/reconnect passed.");
  }
  console.log("Local database, protected login and setup reopened with the same data directory.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
