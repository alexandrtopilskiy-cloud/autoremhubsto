const { app, BrowserWindow, WebContentsView, dialog, ipcMain, Menu, session, webContents } = require("electron");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { nextView, reachable, connectionMonitor, indicator } = require("./navigation.cjs");
const { displayVersion } = require("./package.json");
const { secureUserDirectory, startCabinet, removeDetachedCluster } = require("./runtime.cjs");
const { prepareReactivation, resumeReactivation } = require("./reactivate.cjs");
const { assertCleanupState, assertIntentKey } = require("./shutdown-journal.cjs");
const { keyFileFor, prepareKeyScope, cleanupKeyStaging } = require("./workstation-key.cjs");
const { pendingDetach, recordDetach, confirmDetach, authorizeReactivation, clearJournal, finishKeyCleanup } = require("./detach.cjs");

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
  const keyFile = keyFileFor(dataDirectory);
  // Electron needs a profile before app.ready. The launcher later restricts the parent to the current account.
  mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }

  let window, startup, pollTimer, connectionTimer, stopping = false;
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
    clearTimeout(connectionTimer);
    startup.then((instance) => instance.stop()).catch(() => {}).finally(() => app.quit());
  });

  app.whenReady().then(async () => {
    window = new BrowserWindow({
      title: "AutoRemHub СТО",
      width: 1366,
      height: 900,
      minWidth: 850,
      minHeight: 620,
      autoHideMenuBar: false,
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        preload: path.join(__dirname, "status-preload.cjs"),
      },
    });
    // The local header stays alive while the website loads, stalls or changes origin.
    const host = window.webContents;
    host.on("will-navigate", event => event.preventDefault());
    host.setWindowOpenHandler(() => ({ action: "deny" }));
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const cabinet = view.webContents;
    window.contentView.addChildView(view);
    let notice = "";
    const layout = () => {
      const [width, height] = window.getContentSize();
      const top = notice ? 90 : 40;
      view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    };
    layout();
    window.on("resize", layout);
    window.on("focus", () => { if (!cabinet.isDestroyed()) cabinet.focus(); });
    window.on("closed", () => {
      if (!cabinet.isDestroyed()) cabinet.close();
    });
    let instance;
    let reactivationReady;
    let resetting = false;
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
    secureNavigation(cabinet);
    app.on("web-contents-created", (_event, contents) => secureNavigation(contents));
    let mode;
    let problem;
    let lastSync;
    let syncing = false;
    let disconnected = false;
    let webAvailable = false;
    let opening;
    let localRequested = false;
    const closed = () => stopping || window.isDestroyed() || cabinet.isDestroyed();
    let navigation = 0;
    const atLocal = () => instance && cabinet.getURL().startsWith(instance.origin + "/");
    const openLocal = async (manual) => {
      if (closed() || !instance) return;
      if (manual) localRequested = true;
      if (opening === "local" || (atLocal() && !opening)) return;
      localRequested = manual;
      const attempt = ++navigation;
      opening = "local";
      try {
        await cabinet.loadURL(instance.loginUrl);
        if (!closed() && attempt === navigation) menu();
      } catch (error) {
        if (!closed() && attempt === navigation && error.code !== "ERR_ABORTED") {
          problem = "Не удалось открыть локальную базу. Проверьте журнал запуска.";
          mode = "error";
          menu();
          dialog.showErrorBox("Локальный кабинет", problem);
        }
      } finally {
        if (attempt === navigation) opening = undefined;
      }
    };
    const openCloud = async () => {
      if (stopping || window.isDestroyed()) return;
      if (opening === "cloud") return;
      localRequested = false;
      opening = "cloud";
      const attempt = ++navigation;
      const fallback = () => {
        if (attempt !== navigation || closed()) return;
        disconnected = true;
        if (mode !== "disabled") void openLocal(false);
      };
      // A stalled web navigation must never stop the write-lease heartbeat.
      const timeout = setTimeout(() => startup.then(fallback, () => {}), 12_000);
      try {
        await cabinet.loadURL(cloud + "/");
        if (!closed() && attempt === navigation) {
          disconnected = false;
          webAvailable = true;
          menu();
        }
      } catch (error) {
        if (error.code !== "ERR_ABORTED") await startup.then(fallback, () => {});
      } finally {
        clearTimeout(timeout);
        if (attempt === navigation) opening = undefined;
      }
    };
    window.on("page-title-updated", event => event.preventDefault());
    const status = () => indicator({
      mode, local: atLocal(), disconnected, webAvailable, syncing,
      lastSync: lastSync?.toLocaleTimeString("ru-RU"), ready: !!instance,
    });
    const renderStatus = () => {
      if (closed()) return;
      notice = atLocal() && mode === "conflict" && !disconnected ? problem?.split("\n")[0] ?? "" : "";
      layout();
      host.send("cabinet-status", { ...status(), notice });
    };
    let details;
    const requestReactivation = async () => {
      if (!reactivationReady || syncing || resetting || closed()) return;
      const answer = await dialog.showMessageBox(window, {
        type: "warning", buttons: ["Отмена", "Подготовить новую привязку"], defaultId: 0, cancelId: 0,
        message: "Повторная настройка резерва",
        detail: "Для новой привязки потребуется новый ключ и актуальный снимок СТО. Старая локальная копия будет заменена.",
      });
      if (answer.response !== 1 || !reactivationReady || syncing || resetting || closed()) return;
      const intent = reactivationReady;
      resetting = true;
      clearTimeout(pollTimer);
      // Claim retirement before stopping or deleting anything. If detach won,
      // resume polling so the normal detach journal can handle it instead.
      try {
        await authorizeReactivation(intent, { keyFile });
      } catch (error) {
        resetting = false;
        reactivationReady = undefined;
        mode = "error";
        problem = "Повторная настройка не разрешена. Локальная база сохранена. " + error.message;
        menu();
        if (!closed()) pollTimer = setTimeout(poll, 5000);
        return;
      }
      if (closed()) return;
      clearTimeout(connectionTimer);
      try {
        await instance.stop();
        await cleanupKeyStaging(dataDirectory);
        await prepareReactivation(dataDirectory, directory, intent, { keyFile });
        app.relaunch();
        app.quit();
      } catch (error) {
        mode = "error";
        problem = "Повторная настройка не завершена. Перезапустите приложение. " + error.message;
        menu();
      }
    };
    const menu = () => {
      if (closed()) return;
      details = WindowMenu(mode, problem, openCloud, instance && (() => openLocal(true)), lastSync, status, cabinet, reactivationReady && !syncing && !resetting ? requestReactivation : undefined);
      renderStatus();
    };
    ipcMain.on("cabinet-control", (event, command) => {
      if (closed() || event.sender !== host || event.senderFrame !== host.mainFrame) return;
      if (command === "details") void details?.();
      if (command === "switch") {
        if (atLocal()) void openCloud();
        else if (instance) void openLocal(true);
      }
    });
    host.on("did-finish-load", renderStatus);
    await window.loadFile(path.join(__dirname, "status.html"));
    cabinet.on("did-finish-load", () => {
      if (closed()) return;
      cabinet.focus();
      renderStatus();
    });
    // Web login and workshop selection are available even without a paired workstation.
    const completeDetach = async (intent) => {
      await assertIntentKey(intent, keyFile);
      await cleanupKeyStaging(dataDirectory);
      await removeDetachedCluster({ directory, dataDirectory });
      await confirmDetach(intent, { keyFile });
      await clearJournal(dataDirectory, keyFile);
    };
    startup = (async () => {
      await secureUserDirectory(dataDirectory);
      await assertCleanupState(dataDirectory);
      await prepareKeyScope(dataDirectory);
      await finishKeyCleanup(dataDirectory, keyFile);
      await resumeReactivation(dataDirectory, directory, { keyFile });
      const pending = await pendingDetach(dataDirectory);
      if (pending) await completeDetach(pending);
      return startCabinet({ directory, dataDirectory });
    })();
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
    // A snapshot exchange can take minutes. Never wait for it to leave a dead website.
    const monitor = connectionMonitor();
    const request = (url, options) => session.defaultSession.fetch(url, { ...options, credentials: "omit" });
    const checkConnection = async () => {
      if (closed()) return;
      const ok = await reachable(cloud, request);
      const state = monitor(ok);
      if (closed()) return;
      const wasAvailable = webAvailable;
      webAvailable = ok;
      const wasDisconnected = disconnected;
      disconnected = !ok && (state.disconnected || wasDisconnected);
      if (disconnected && mode !== "disabled" && !atLocal() && !opening) void openLocal(false);
      if (wasDisconnected && ok && mode === "setup" && atLocal() && !localRequested) void openCloud();
      if (wasDisconnected !== disconnected || wasAvailable !== webAvailable) menu();
      connectionTimer = setTimeout(checkConnection, 5000);
    };
    void checkConnection();
    const poll = async () => {
      if (stopping || resetting || window.isDestroyed()) return;
      reactivationReady = undefined;
      const progress = setTimeout(() => {
        syncing = true;
        renderStatus();
      }, 1500);
      const result = await fetch(instance.origin + "/api/local/sync", {
        method: "POST", headers: { "x-sto-desktop": instance.accessKey }, signal: AbortSignal.timeout(300_000),
      }).then(async response => {
        if (!response.ok) throw new Error("Локальный кабинет не ответил.");
        return response.json();
      }).catch(error => ({ mode: "error", error: error.message }));
      if (stopping || window.isDestroyed()) return;
      clearTimeout(progress);
      syncing = false;
      if (result.mode === "detach-authorized") {
        try {
          await recordDetach(dataDirectory, result.detach, keyFile);
          clearTimeout(connectionTimer);
          await instance.stop();
          await completeDetach(result.detach);
          app.relaunch();
          app.quit();
          return;
        } catch (error) {
          mode = "error";
          problem = "Отвязка не завершена. Перезапустите приложение. " + error.message;
          menu();
          return;
        }
      }
      reactivationReady = result.mode === "disabled" ? result.reactivationReady : undefined;
      const previous = mode;
      mode = result.mode;
      problem = result.error;
      if (mode === "online") lastSync = new Date();
      const view = nextView({ mode, previous, local: atLocal(), manual: localRequested, disconnected, webAvailable });
      if (view === "local" && !opening) void openLocal(false);
      if (view === "cloud" && !opening) void openCloud();
      if (view === "refresh" && !opening && cabinet.getURL().startsWith(instance.origin + "/app")) {
        cabinet.reload();
      }
      menu();
      pollTimer = setTimeout(poll, mode === "waiting" || mode === "setup" ? 5000 : 12_000);
    };
    menu();
    void poll();
  }).catch((error) => {
    dialog.showErrorBox("AutoRemHub СТО", `${error.message}\n\nЖурнал запуска: ${path.join(dataDirectory, "startup.log")}`);
    app.quit();
  });
}

function WindowMenu(mode, problem, openCloud, openLocal, lastSync, status, cabinet, reactivate) {
  const details = () => dialog.showMessageBox({
    title: "AutoRemHub СТО", message: status().state,
    detail: [
      problem,
      mode === "setup" && "Подключитесь к интернету и выберите «Настроить офлайн-кабинет» (Ctrl+Shift+L). Коды выдаются на сайте в разделе «Резервный ПК».",
      lastSync ? "Последняя сверка в этом сеансе: " + lastSync.toLocaleString("ru-RU") : "С момента запуска успешной сверки ещё не было.",
      "Версия Программы " + displayVersion,
    ].filter(Boolean).join("\n"),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: "Режим работы",
    submenu: [
      { label: status().state, enabled: false },
      { label: "Открыть онлайн-кабинет", accelerator: "Ctrl+Shift+O", click: openCloud },
      { label: mode === "setup" ? "Настроить офлайн-кабинет" : "Открыть локальный кабинет",
        accelerator: "Ctrl+Shift+L", enabled: !!openLocal, click: openLocal },
      { label: "Настроить резерв заново", enabled: !!reactivate, click: reactivate },
      { label: "Состояние синхронизации", click: details },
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
      { label: "Обновить", accelerator: "Ctrl+R", click: () => cabinet.reload() },
      { role: "zoomIn", label: "Увеличить" }, { role: "zoomOut", label: "Уменьшить" },
      { role: "resetZoom", label: "Исходный масштаб" },
      { label: "Печать", accelerator: "Ctrl+P", click: () => (webContents.getFocusedWebContents() ?? cabinet).print() },
    ],
  }]));
  return details;
}
