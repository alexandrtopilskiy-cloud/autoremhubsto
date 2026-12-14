// Initial setup is optional. Only the synchronization service can authorize offline writes.
function nextView({ mode, previous, local, manual }) {
  if (mode === "offline" && !local) return "local";
  if (mode === "online" && local && !manual && previous !== "online") return "cloud";
  if (mode !== previous && local && previous && previous !== "setup") return "refresh";
  return "stay";
}

module.exports = { nextView };
