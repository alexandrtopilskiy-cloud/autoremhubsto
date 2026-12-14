const { app, BrowserWindow, dialog, Menu, session } = require("electron");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { nextView } = require("./navigation.cjs");
const { displayVersion } = require("./package.json");
const { startCabinet } = require("./runtime.cjs");

const dataOption = process.argv.find((argument) => argument.startsWith("--offline-data="))?.slice("--offline-data=".length);
if (!dataOption || !path.isAbsolute(dataOption)) {
  dialog.showErrorBox("AutoRemHub СТО", "Запустите офлайн-кабинет через ярлык, созданный программой установки.");
  app.exit(1);
} else {
  run(path.join(dataOption, "AutoRemHub-Cabinet"));
}

function run(dataDirectory) {
  const directory = path.dirname(__dirname);
  const profile = path.join(dataDirectory, "profile");
  // Electron needs a profile before app.ready. The launcher later restricts the parent to the current account.
  mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }

  let window, startup, pollTimer, stopping = false;
  app.on("second-instance", () => {
    if (!window?.isDestroyed()) {
      window?.restore();
      window?.focus();
    }
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (!startup || stopping) return;
    event.preventDefault();
    stopping = true;
    clearTimeout(pollTimer);
    startup.then((instance) => instance.stop()).catch(() => {}).finally(() => app.quit());
  });

  app.whenReady().then(async () => {
    window = new BrowserWindow({
      title: "AutoRemHub СТО",
      width: 1366,
      height: 900,
      minWidth: 850,
      minHeight: 620,
      autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    let instance;
    const cloud = "https://sto.autoremhub.ru";
    const trusted = (url) => {
      try { return [instance?.origin, cloud].includes(new URL(url).origin); } catch { return false; }
    };
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    const secureNavigation = (contents) => {
      const guard = (event, url) => { if (!trusted(url)) event.preventDefault(); };
      contents.on("will-navigate", guard);
      contents.on("will-redirect", guard);
      contents.setWindowOpenHandler(({ url }) => trusted(url) ? { action: "allow" } : { action: "deny" });
    };
    secureNavigation(window.webContents);
    app.on("web-contents-created", (_event, contents) => secureNavigation(contents));
    let mode;
    let problem;
    let localRequested = false;
    let navigation = 0;
    const atLocal = () => instance && window.webContents.getURL().startsWith(instance.origin + "/");
    const openLocal = async (manual) => {
      if (stopping || window.isDestroyed() || !instance) return;
      localRequested = manual;
      navigation++;
      if (atLocal()) return;
      try {
        await window.loadURL(instance.loginUrl);
      } catch (error) {
        if (!stopping && error.code !== "ERR_ABORTED") dialog.showErrorBox("Локальный кабинет", error.message);
      }
    };
    const openCloud = async () => {
      if (stopping || window.isDestroyed()) return;
      localRequested = false;
      const attempt = ++navigation;
      const fallback = () => {
        if (attempt === navigation && !stopping) void openLocal(false);
      };
      // A stalled web navigation must never stop the write-lease heartbeat.
      const timeout = setTimeout(() => startup.then(fallback, () => {}), 12_000);
      try {
        await window.loadURL(cloud + "/");
      } catch (error) {
        if (error.code !== "ERR_ABORTED") await startup.then(fallback, () => {});
      } finally {
        clearTimeout(timeout);
      }
    };
    const menu = () => WindowMenu(mode, problem, openCloud, instance && (() => openLocal(true)));
    // Web login and workshop selection are available even without a paired workstation.
    startup = startCabinet({ directory, dataDirectory });
    menu();
    void openCloud();
    try {
      instance = await startup;
    } catch (error) {
      if (stopping) return;
      mode = "error";
      problem = error.message;
      menu();
      dialog.showErrorBox("Локальный резерв недоступен", error.message + "\nЖурнал запуска: " + path.join(dataDirectory, "startup.log"));
      return;
    }
    if (stopping || window.isDestroyed()) return;
    const poll = async () => {
      if (stopping || window.isDestroyed()) return;
      const result = await fetch(instance.origin + "/api/local/sync", {
        method: "POST", headers: { "x-sto-desktop": instance.accessKey }, signal: AbortSignal.timeout(300_000),
      }).then(async response => {
        if (!response.ok) throw new Error("Локальный кабинет не ответил.");
        return response.json();
      }).catch(error => ({ mode: "error", error: error.message }));
      if (stopping || window.isDestroyed()) return;
      const previous = mode;
      mode = result.mode;
      problem = result.error;
      const view = nextView({ mode, previous, local: atLocal(), manual: localRequested });
      if (view === "local") void openLocal(false);
      if (view === "cloud") void openCloud();
      if (view === "refresh" && window.webContents.getURL().startsWith(instance.origin + "/app")) {
        window.webContents.reload();
      }
      menu();
      pollTimer = setTimeout(poll, 12_000);
    };
    menu();
    void poll();
  }).catch((error) => {
    dialog.showErrorBox("AutoRemHub СТО", `${error.message}\n\nЖурнал запуска: ${path.join(dataDirectory, "startup.log")}`);
    app.quit();
  });
}

function WindowMenu(mode, problem, openCloud, openLocal) {
  const labels = {
    online: "Онлайн · синхронизация завершена",
    offline: "Офлайн · запись на этом ПК",
    setup: "Офлайн-резерв не настроен",
    waiting: "Ожидаем восстановления связи",
    error: "Синхронизация приостановлена",
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: "Режим работы",
    submenu: [
      { label: labels[mode] ?? "Проверяем связь с сервером", enabled: false },
      { label: "Открыть онлайн-кабинет", accelerator: "Ctrl+Shift+O", click: openCloud },
      { label: mode === "setup" ? "Настроить офлайн-кабинет" : "Открыть локальный кабинет",
        accelerator: "Ctrl+Shift+L", enabled: !!openLocal, click: openLocal },
      { label: "Состояние синхронизации", click: () => dialog.showMessageBox({
        title: "AutoRemHub СТО", message: labels[mode] ?? "Проверяем связь с сервером",
        detail: [problem, "Версия Программы " + displayVersion].filter(Boolean).join("\n"),
      }) },
    ],
  }, {
    label: "Правка",
    submenu: [
      { role: "undo", label: "Отменить" }, { role: "redo", label: "Повторить" },
      { role: "cut", label: "Вырезать" }, { role: "copy", label: "Копировать" },
      { role: "paste", label: "Вставить" }, { role: "selectAll", label: "Выделить всё" },
    ],
  }, {
    label: "Вид",
    submenu: [
      { role: "reload", label: "Обновить" },
      { role: "zoomIn", label: "Увеличить" }, { role: "zoomOut", label: "Уменьшить" },
      { role: "resetZoom", label: "Исходный масштаб" },
      { label: "Печать", accelerator: "Ctrl+P", click: () => BrowserWindow.getFocusedWindow()?.webContents.print() },
    ],
  }]));
}
