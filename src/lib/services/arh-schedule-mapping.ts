// Pure configuration helpers; usable by the UI and the future availability API.
export type RemoteWorkGroup = { groupCode: string; groupName: string };
export type LocalWorkGroup = { id: string; name: string };
export type GroupMapping = { remoteGroupCode: string; remoteGroupName: string; workGroupId: string };
export type WorkMapping = { remoteWorkTypeId: string; workGroupId: string };

export function remoteGroupKey(group: RemoteWorkGroup) {
  return JSON.stringify([group.groupCode, group.groupName]);
}

function mappingKey(mapping: GroupMapping) {
  return remoteGroupKey({ groupCode: mapping.remoteGroupCode, groupName: mapping.remoteGroupName });
}

// Conservative exact match after only Unicode normalization, case and spaces.
// No fuzzy matching, similar-name guesses or creation of local groups.
function normalized(name: string) {
  return name.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("ru-RU");
}

export function suggestGroupMappings(remote: readonly RemoteWorkGroup[], local: readonly LocalWorkGroup[], saved: readonly GroupMapping[]) {
  const localByName = new Map<string, LocalWorkGroup[]>();
  for (const group of local) {
    const name = normalized(group.name);
    const groups = localByName.get(name) ?? [];
    groups.push(group);
    localByName.set(name, groups);
  }
  const remoteCounts = new Map<string, number>();
  for (const group of remote) {
    const name = normalized(group.groupName);
    remoteCounts.set(name, (remoteCounts.get(name) ?? 0) + 1);
  }
  const existing = new Map(saved.map(mapping => [mappingKey(mapping), mapping.workGroupId]));
  return remote.map(group => {
    const savedWorkGroupId = existing.get(remoteGroupKey(group)) ?? null;
    const name = normalized(group.groupName);
    const candidates = localByName.get(name);
    const suggestedWorkGroupId = !savedWorkGroupId && name && candidates?.length === 1 && remoteCounts.get(name) === 1
      ? candidates[0].id : null;
    return { ...group, savedWorkGroupId, suggestedWorkGroupId };
  });
}

/** Only persisted mappings are usable for scheduling. Work-specific exceptions
 * always win. The future API must obtain group identity from the ARH catalog.
 */
export function resolveArhWorkGroup(
  work: RemoteWorkGroup & { id: string },
  overrides: readonly WorkMapping[],
  groups: readonly GroupMapping[],
): string | null {
  return overrides.find(mapping => mapping.remoteWorkTypeId === work.id)?.workGroupId
    ?? groups.find(mapping => mappingKey(mapping) === remoteGroupKey(work))?.workGroupId
    ?? null;
}
