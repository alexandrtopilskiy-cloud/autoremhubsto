import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { requireSession } from "../auth";
import { assertCan } from "../permissions";
import { isLocalRuntime } from "../local-runtime";
import { prisma } from "../db";
import { UserError } from "../errors";
import { lockSchedule } from "./order-booking";
import { fetchArhGroupCatalog, remoteGroupSchema } from "./arh-work-catalog";
import { remoteGroupKey } from "./arh-schedule-mapping";

const id = z.string().min(1).max(128);
const capabilityInput = z.object({
  workplaceId: id,
  workGroupIds: z.array(id).max(200),
}).strict();
const mappingInput = z.object({
  remoteWorkTypeId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  workGroupId: id.nullable(),
}).strict();

async function assertScheduleOnline(tx: Prisma.TransactionClient, companyId: string) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { platformBlockedAt: true } });
  if (company.platformBlockedAt) throw new UserError("СТО заблокирована");
  const reserve = await tx.offlineReserve.findUnique({ where: { companyId }, select: { phase: true } });
  const desktop = await tx.offlineDesktopSync.findUnique({ where: { companyId }, select: { leaseUntil: true, localMode: true } });
  if ((reserve && reserve.phase !== "ONLINE") ||
      (desktop?.leaseUntil && desktop.leaseUntil.getTime() <= Date.now()) || desktop?.localMode != null)
    throw new UserError("СТО находится в автономном режиме или ожидает синхронизации");
}

async function authorize() {
  const s = await requireSession();
  assertCan(s.perms, "settings", "FULL");
  if (s.cloudReadOnly || isLocalRuntime()) throw new UserError("Настройка доступна только в облачном кабинете");
  return s.companyId;
}

export async function listArhScheduleConfig() {
  const companyId = await authorize();
  return prisma.$transaction(async (tx) => {
    await lockSchedule(tx, companyId);
    return {
      workplaces: await tx.workplace.findMany({
        where: { companyId }, orderBy: [{ position: "asc" }, { id: "asc" }],
        select: { id: true, name: true, active: true, capabilities: { select: { workGroupId: true } } },
      }),
      groups: await tx.workGroup.findMany({
        where: { companyId }, orderBy: [{ position: "asc" }, { id: "asc" }],
        select: { id: true, name: true },
      }),
      mappings: await tx.arhWorkMapping.findMany({ where: { companyId }, orderBy: { remoteWorkTypeId: "asc" } }),
      groupMappings: await tx.arhWorkGroupMapping.findMany({ where: { companyId }, orderBy: [{ remoteGroupCode: "asc" }, { remoteGroupName: "asc" }] }),
    };
  });
}

export async function setWorkplaceCapabilities(input: unknown) {
  const companyId = await authorize();
  const data = capabilityInput.parse(input);
  const groups = [...new Set(data.workGroupIds)];
  await prisma.$transaction(async (tx) => {
    await lockSchedule(tx, companyId);
    await assertScheduleOnline(tx, companyId);
    if (!await tx.workplace.findFirst({ where: { companyId, id: data.workplaceId }, select: { id: true } }))
      throw new UserError("Пост не найден");
    if (await tx.workGroup.count({ where: { companyId, id: { in: groups } } }) !== groups.length)
      throw new UserError("Группа работ не найдена");
    await tx.workplaceCapability.deleteMany({ where: { companyId, workplaceId: data.workplaceId } });
    if (groups.length) await tx.workplaceCapability.createMany({
      data: groups.map(workGroupId => ({ companyId, workplaceId: data.workplaceId, workGroupId })),
    });
  });
}

export async function setArhWorkMapping(input: unknown) {
  const companyId = await authorize();
  const data = mappingInput.parse(input);
  await prisma.$transaction(async (tx) => {
    await lockSchedule(tx, companyId);
    await assertScheduleOnline(tx, companyId);
    const key = { companyId, remoteWorkTypeId: data.remoteWorkTypeId };
    if (data.workGroupId === null) {
      await tx.arhWorkMapping.deleteMany({ where: key });
      return;
    }
    const workGroupId = data.workGroupId;
    if (!await tx.workGroup.findFirst({ where: { companyId, id: workGroupId }, select: { id: true } }))
      throw new UserError("Группа работ не найдена");
    await tx.arhWorkMapping.upsert({
      where: { companyId_remoteWorkTypeId: key },
      create: { ...key, workGroupId },
      update: { workGroupId },
    });
  });
}


const groupChangeSchema = remoteGroupSchema.extend({
  previousWorkGroupId: id.nullable(),
  workGroupId: id.nullable(),
});
const groupMappingsInput = z.object({
  connectionId: z.string().uuid(),
  changes: z.array(groupChangeSchema).min(1).max(500),
}).strict().refine(value =>
  new Set(value.changes.map(remoteGroupKey)).size === value.changes.length, "Группа указана несколько раз");

export async function setArhGroupMappings(input: unknown) {
  const companyId = await authorize();
  const data = groupMappingsInput.parse(input);
  // Authenticated remote read, outside database locks. Never trust a browser
  // to invent a group identity or reuse a preview from a different connection.
  const catalog = await fetchArhGroupCatalog();
  const identities = new Set(catalog.items.map(remoteGroupKey));
  if (catalog.connectionId !== data.connectionId || data.changes.some(group => !identities.has(remoteGroupKey(group)))) {
    throw new UserError("Справочник или подключение ARH изменились. Обновите настройки");
  }
  await prisma.$transaction(async tx => {
    await lockSchedule(tx, companyId);
    await assertScheduleOnline(tx, companyId);
    const [active] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "ArhConnection" WHERE "companyId" = ${companyId}
      AND "connectionId" = ${data.connectionId}::uuid AND active AND "revokedAt" IS NULL FOR UPDATE
    `;
    if (!active) throw new UserError("Подключение ARH изменилось. Обновите настройки");

    const targetIds = [...new Set(data.changes.flatMap(change => change.workGroupId === null ? [] : [change.workGroupId]))];
    if (await tx.workGroup.count({ where: { companyId, id: { in: targetIds } } }) !== targetIds.length) {
      throw new UserError("Группа работ СТО не найдена");
    }
    const current = await tx.arhWorkGroupMapping.findMany({ where: { companyId } });
    const byKey = new Map(current.map(mapping => [
      remoteGroupKey({ groupCode: mapping.remoteGroupCode, groupName: mapping.remoteGroupName }), mapping.workGroupId,
    ]));
    // Check ALL rows before changing any; another administrator's choice
    // must not be overwritten by a stale bulk preview.
    if (data.changes.some(change => (byKey.get(remoteGroupKey(change)) ?? null) !== change.previousWorkGroupId)) {
      throw new UserError("Соответствия уже изменились. Обновите настройки");
    }
    for (const change of data.changes) {
      const key = { companyId, remoteGroupCode: change.groupCode, remoteGroupName: change.groupName };
      if (change.workGroupId === null) {
        await tx.arhWorkGroupMapping.deleteMany({ where: key });
      } else {
        const workGroupId = change.workGroupId;
        await tx.arhWorkGroupMapping.upsert({
          where: { companyId_remoteGroupCode_remoteGroupName: key },
          create: { ...key, workGroupId },
          update: { workGroupId },
        });
      }
    }
  });
}
