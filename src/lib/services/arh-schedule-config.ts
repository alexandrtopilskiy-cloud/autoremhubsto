import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { requireSession } from "../auth";
import { assertCan } from "../permissions";
import { isLocalRuntime } from "../local-runtime";
import { prisma } from "../db";
import { UserError } from "../errors";
import { lockSchedule } from "./order-booking";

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
  const reserve = await tx.offlineReserve.findUnique({ where: { companyId }, select: { phase: true } });
  const desktop = await tx.offlineDesktopSync.findUnique({ where: { companyId }, select: { leaseUntil: true } });
  if ((reserve && reserve.phase !== "ONLINE") ||
      (desktop?.leaseUntil && desktop.leaseUntil.getTime() <= Date.now()))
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
