const assert = require("node:assert/strict");
const path = require("node:path");
const { packageVersion } = require("./stage-version.cjs");

async function main() {
  const [, , directory, dataDirectory] = process.argv;
  const installed = path.join(directory, "desktop");
  const { startCabinet } = require(path.join(installed, "runtime.cjs"));
  const { nextView } = require(path.join(installed, "navigation.cjs"));
  const { version, displayVersion } = require(path.join(installed, "package.json"));
  const { config } = require(path.join(directory, "app/.next/required-server-files.json"));
  assert.deepEqual({ version, displayVersion }, packageVersion(config.env.NEXT_PUBLIC_APP_VERSION));
  assert.equal(nextView({ mode: "setup", local: false }), "stay");
  assert.equal(nextView({ mode: "offline", previous: "waiting", local: false }), "local");
  assert.equal(nextView({ mode: "online", previous: "offline", local: true }), "cloud");
  assert.equal(nextView({ mode: "online", previous: "offline", local: true, manual: true }), "refresh");
  console.log("Installed Windows and web version:", displayVersion);
  for (let launch = 0; launch < 2; launch++) {
    const cabinet = await startCabinet({ directory, dataDirectory, nodeEnv: process.platform === "win32" ? { ELECTRON_RUN_AS_NODE: "1" } : {} });
    try {
      assert.equal((await fetch(cabinet.origin + "/login")).status, 403);
      const open = await fetch(cabinet.loginUrl, { redirect: "manual" });
      assert.equal(open.status, 303);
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
      assert.match(await setup.text(), /Загрузить снимок/);
    } finally {
      await cabinet.stop();
    }
  }
  console.log("Local database, protected login and setup reopened with the same data directory.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
