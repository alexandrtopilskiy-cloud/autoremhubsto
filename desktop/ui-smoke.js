// Started by smoke.cjs with the installed Electron executable and a disposable CI profile.
const { app, BrowserWindow, session, dialog } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const installed = process.argv.find(arg => arg.startsWith("--smoke-app=")).slice("--smoke-app=".length);
const result = path.join(__dirname, "ui-smoke-result.txt");
let online = true;
let stage = "Запуск окна";
const fail = error => {
  fs.writeFileSync(result, stage + ": " + error.message);
  app.exit(1);
};
dialog.showErrorBox = (title, message) => fail(new Error(title + " " + message));
app.disableHardwareAcceleration();
app.once("ready", () => {
  // The actual website and production accounts are never contacted by this test.
  session.defaultSession.protocol.handle("https", request => {
    if (!online) return new Response("Offline", { status: 503 });
    if (new URL(request.url).pathname === "/api/offline/write-mode") {
      return Response.json({ readOnly: true }, { status: 401 });
    }
    return new Response("<html><body>Test cabinet</body></html>", { headers: { "Content-Type": "text/html" } });
  });
});
require(path.join(installed, "desktop/main.cjs"));

async function waitFor(name, check) {
  stage = name;
  for (let count = 0; count < 150; count++) {
    if (await check()) return;
    await sleep(250);
  }
  throw new Error("Состояние не достигнуто");
}

async function test() {
  await app.whenReady();
  await waitFor("Окно", () => BrowserWindow.getAllWindows().length);
  const win = BrowserWindow.getAllWindows()[0];
  const host = win.webContents;
  const header = () => host.executeJavaScript("document.body.innerText");
  await waitFor("Статус без привязки", async () => (await header()).includes("Онлайн · Резерв не настроен"));
  const view = win.contentView.children.find(child => child.webContents && child.webContents !== host);
  assert.ok(view && view.getBounds().y >= 40);
  const url = () => view.webContents.getURL();
  const click = () => host.executeJavaScript("document.getElementById('action').click()");
  await click();
  await waitFor("Прямое открытие настройки", () => url().endsWith("/local-setup"));
  await waitFor("Оба одноразовых кода", () => view.webContents.executeJavaScript(
    "['pairingCode','code','password'].every(n => document.getElementsByName(n)[0]?.offsetWidth > 0)"));
  await click();
  await waitFor("Возврат на сайт", () => url().startsWith("https:"));
  online = false;
  await waitFor("Обрыв связи", async () => url().endsWith("/local-setup") && (await header()).includes("Офлайн · Резерв не настроен"));
  online = true;
  await waitFor("Восстановление связи", async () => url().startsWith("https:") && (await header()).includes("Онлайн · Резерв не настроен"));
  fs.writeFileSync(result, "OK");
  win.close();
}
test().catch(fail);
