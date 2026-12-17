// Display state is independent of permission to write. Only sync may grant EDIT.
function nextView({ mode, previous, local, manual, disconnected, webAvailable }) {
  if (mode === "disabled") return local && webAvailable && !manual ? "cloud" : "stay";
  if (!local && (disconnected || mode === "offline" || (mode === "waiting" && !webAvailable))) return "local";
  if (local && !manual && !disconnected && mode === "online") return "cloud";
  if (local && mode !== previous && (mode === "offline" || previous === "offline")) return "refresh";
  return "stay";
}

// No session or device credentials. A 401 JSON reply also proves the website is reachable.
async function reachable(cloud, request = fetch) {
  try {
    const response = await request(cloud + "/api/offline/write-mode", {
      signal: AbortSignal.timeout(3500), redirect: "error", cache: "no-store",
    });
    return (response.ok || response.status === 401) && typeof (await response.json()).readOnly === "boolean";
  } catch {
    return false;
  }
}

function connectionMonitor() {
  let misses = 0;
  return (ok) => {
    misses = ok ? 0 : misses + 1;
    return { disconnected: misses >= 2 };
  };
}

module.exports = { nextView, reachable, connectionMonitor };

// These are display hints, never authorization. A reachable website is not a verified replica.
function indicator({ mode, local, disconnected, webAvailable, syncing, lastSync, ready }) {
  const connection = disconnected ? "Офлайн" : webAvailable ? "Онлайн" : "Проверка связи";
  const view = local ? "Локальный кабинет" : "Веб-кабинет";
  const action = local ? "Вернуться на сайт" : !ready ? "" : mode === "setup" ? "Настроить офлайн-кабинет" : "Открыть локальную базу";
  const status = (tone, state) => ({ tone, state, view, action, time: lastSync ? "Сверка " + lastSync : "" });
  if (mode === "conflict" && !disconnected) return status("red", connection + " · Требуется решение мастера на сайте");
  if (mode === "error") return status("red", connection + " · Ошибка синхронизации");
  if (mode === "disabled") return status("amber", connection + " · Автоматический резерв отключён · Локальная запись запрещена");
  if (mode === "setup") return status("amber", connection + " · Резерв не настроен");
  if (syncing) return status("blue", connection + " · Идёт сверка баз");
  if (mode === "offline") return status("amber", local ? "Офлайн · Запись на этом ПК" : "Офлайн · Открываем локальную базу");
  if (mode === "waiting" || disconnected) {
    return status("amber", connection + (local ? " · Только просмотр · Ожидаем сверки" : " · Сверка не завершена"));
  }
  if (mode === "online" && webAvailable) {
    return status("green", "Онлайн · Базы синхронизированы" + (local ? " · Только просмотр" : ""));
  }
  return status("blue", connection + " · Проверяем резерв");
}

module.exports.indicator = indicator;
