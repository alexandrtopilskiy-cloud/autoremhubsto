const { unlink } = require("node:fs/promises");
const { removeDetachedCluster } = require("./runtime.cjs");
const { journalPath, assertCleanupState, readIntent, writeIntent, assertKeyFile, removeRetiredKey } = require("./shutdown-journal.cjs");

async function resumeReactivation(dataDirectory, directory, { keyFile, removeCluster = removeDetachedCluster } = {}) {
  if (await assertCleanupState(dataDirectory) !== "reactivate") return;
  assertKeyFile(keyFile);
  const marker = journalPath(dataDirectory, "reactivate");
  const intent = await readIntent(marker);
  if (!intent) throw new Error("Журнал повторной настройки исчез.");
  await removeCluster({ directory, dataDirectory });
  await removeRetiredKey(intent, keyFile);
  await unlink(marker);
}
// Called only after signed server authorization. Store its exact identity,
// not a generic flag that could authorize deleting a different key later.
async function prepareReactivation(dataDirectory, directory, intent, options) {
  assertKeyFile(options?.keyFile);
  const active = await assertCleanupState(dataDirectory);
  if (active && active !== "reactivate") throw new Error("Другая операция отключения уже выполняется.");
  await writeIntent(journalPath(dataDirectory, "reactivate"), intent);
  await resumeReactivation(dataDirectory, directory, options);
}
module.exports = { prepareReactivation, resumeReactivation };
