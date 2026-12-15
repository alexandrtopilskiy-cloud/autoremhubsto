// Runs only in the packaged status strip. The cabinet has no IPC bridge.
const { ipcRenderer } = require("electron");
window.addEventListener("DOMContentLoaded", () => {
  const byId = id => document.getElementById(id);
  ipcRenderer.on("cabinet-status", (_event, data) => {
    byId("notice").textContent = data.notice;
    byId("view").textContent = data.view;
    byId("action").hidden = !data.action;
    byId("action").textContent = data.action;
    byId("state").textContent = data.state;
    byId("status").dataset.tone = data.tone;
    byId("time").textContent = data.time;
  });
  byId("status").onclick = () => ipcRenderer.send("cabinet-control", "details");
  byId("action").onclick = () => ipcRenderer.send("cabinet-control", "switch");
});
