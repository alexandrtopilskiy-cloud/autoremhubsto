const { open, rename, readFile, unlink, rm } = require("node:fs/promises");
const { homedir } = require("node:os");
const path = require("node:path");
const { removeDetachedCluster } = require("./runtime.cjs");
const marker = directory => path.join(directory, "reactivate-pending.json");
async function resumeReactivation(dataDirectory, directory) {
  try {
    if (await readFile(marker(dataDirectory), "utf8") !== "confirmed-disabled-v1") throw new Error("Некорректный журнал повторной настройки.");
  } catch (error) { if (error.code === "ENOENT") return; throw error; }
  await removeDetachedCluster({ directory, dataDirectory });
  await rm(path.join(homedir(), ".autoremhubsto", "workstation-key.pem"), { force: true });
  await unlink(marker(dataDirectory));
}
async function prepareReactivation(dataDirectory, directory) {
  const temp = marker(dataDirectory) + ".tmp";
  const file = await open(temp, "w", 0o600);
  try { await file.writeFile("confirmed-disabled-v1"); await file.sync(); } finally { await file.close(); }
  await rename(temp, marker(dataDirectory));
  await resumeReactivation(dataDirectory, directory);
}
module.exports = { prepareReactivation, resumeReactivation };
