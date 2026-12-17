"use server";

import { listArhScheduleConfig, setWorkplaceCapabilities, setArhWorkMapping, setArhGroupMappings } from "@/lib/services/arh-schedule-config";
import { fetchArhWorkCatalog, fetchArhGroupCatalog } from "@/lib/services/arh-work-catalog";
import type { RemoteWorkGroup } from "@/lib/services/arh-schedule-mapping";
import { UserError } from "@/lib/errors";

async function result<T>(fn: () => Promise<T>) {
  try { return { ok: true as const, data: await fn() }; }
  catch (e) { return { ok: false as const, error: e instanceof UserError ? e.message : "Не удалось выполнить операцию" }; }
}

export async function loadScheduleConfig() { return result(listArhScheduleConfig); }
export async function loadWorkCatalog(after?: string, group?: RemoteWorkGroup) { return result(() => fetchArhWorkCatalog(after, group)); }
export async function loadGroupCatalog() { return result(fetchArhGroupCatalog); }
export async function saveCapabilities(input: unknown) { return result(() => setWorkplaceCapabilities(input)); }
export async function saveMapping(input: unknown) { return result(() => setArhWorkMapping(input)); }

export async function saveGroupMappings(input: unknown) { return result(() => setArhGroupMappings(input)); }
