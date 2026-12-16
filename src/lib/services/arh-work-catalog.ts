import { z } from "zod";
import { requireSession } from "../auth";
import { assertCan } from "../permissions";
import { isLocalRuntime } from "../local-runtime";
import { prisma } from "../db";
import { decrypt } from "../crypto";
import { UserError } from "../errors";
import { arhBaseUrl } from "./arh-endpoint";

const cursor = z.string().regex(/^[1-9][0-9]{0,18}$/);
const pageSchema = z.object({
  items: z.array(z.object({
    id: cursor,
    name: z.string(),
    code: z.string(),
    groupCode: z.string(),
    groupName: z.string(),
  })).max(200),
  nextCursor: cursor.nullable(),
});

export async function fetchArhWorkCatalog(after?: string) {
  const s = await requireSession();
  assertCan(s.perms, "settings", "FULL");
  if (s.cloudReadOnly || isLocalRuntime()) throw new UserError("Справочник доступен в облачном кабинете");
  const connection = await prisma.arhConnection.findUnique({
    where: { companyId: s.companyId },
    include: { company: { select: { platformBlockedAt: true } } },
  });
  if (!connection?.active || connection.revokedAt || connection.company.platformBlockedAt)
    throw new UserError("Подключите интеграцию ARH");
  const url = new URL(arhBaseUrl() + "/catalog/work-types");
  if (after !== undefined) url.searchParams.set("after", cursor.parse(after));
  try {
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + decrypt(connection.outgoingToken), Accept: "application/json" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Catalog request failed");
    return pageSchema.parse(await response.json());
  } catch {
    throw new UserError("Не удалось получить справочник работ ARH. Повторите попытку позднее.");
  }
}
