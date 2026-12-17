import { z } from "zod";
import { requireSession } from "../auth";
import { assertCan } from "../permissions";
import { isLocalRuntime } from "../local-runtime";
import { prisma } from "../db";
import { decrypt } from "../crypto";
import { UserError } from "../errors";
import { arhBaseUrl } from "./arh-endpoint";
import { remoteGroupKey, type RemoteWorkGroup } from "./arh-schedule-mapping";

const cursor = z.string().regex(/^[1-9][0-9]{0,18}$/);
export const remoteGroupSchema = z.object({
  groupCode: z.string().regex(/^[A-Z]{2}$/),
  groupName: z.string().min(1).max(255).refine(name => name.trim().length > 0),
}).strict();
const pageSchema = z.object({
  items: z.array(remoteGroupSchema.extend({
    id: cursor,
    name: z.string(),
    code: z.string(),
  })).max(200),
  nextCursor: cursor.nullable(),
});
const groupCatalogSchema = z.object({
  items: z.array(remoteGroupSchema).max(500).refine(
    items => new Set(items.map(remoteGroupKey)).size === items.length, "Повтор групп ARH",
  ),
});

async function fetchCatalog<T>(path: string, schema: z.ZodType<T>, query?: URLSearchParams) {
  const s = await requireSession();
  assertCan(s.perms, "settings", "FULL");
  if (s.cloudReadOnly || isLocalRuntime()) throw new UserError("Справочник доступен в облачном кабинете");
  const connection = await prisma.arhConnection.findUnique({
    where: { companyId: s.companyId },
    include: { company: { select: { platformBlockedAt: true } } },
  });
  if (!connection?.active || connection.revokedAt || connection.company.platformBlockedAt)
    throw new UserError("Подключите интеграцию ARH");
  const url = new URL(arhBaseUrl() + path);
  if (query) url.search = query.toString();
  try {
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + decrypt(connection.outgoingToken), Accept: "application/json" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Catalog request failed");
    return { data: schema.parse(await response.json()), connectionId: connection.connectionId };
  } catch {
    throw new UserError("Не удалось получить справочник работ ARH. Повторите попытку позднее.");
  }
}

export async function fetchArhWorkCatalog(after?: string, group?: RemoteWorkGroup) {
  const params = new URLSearchParams();
  if (after !== undefined) params.set("after", cursor.parse(after));
  if (group !== undefined) {
    const value = remoteGroupSchema.parse(group);
    params.set("groupCode", value.groupCode);
    params.set("groupName", value.groupName);
  }
  return (await fetchCatalog("/catalog/work-types", pageSchema, params)).data;
}

export async function fetchArhGroupCatalog() {
  const { data, connectionId } = await fetchCatalog("/catalog/work-groups", groupCatalogSchema);
  return { ...data, connectionId };
}
