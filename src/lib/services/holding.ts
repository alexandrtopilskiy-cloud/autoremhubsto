import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { UserError } from "../errors";
import { isWorking } from "./staff";
import { organizationSchema } from "./settings";
import { lockReserve } from "./offline-reserve";

type Tx = Prisma.TransactionClient;
const prefix = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, "Префикс СТО: 2–8 латинских букв или цифр");
const holdingName = z.string().trim().min(2, "Укажите название холдинга").max(160);
const branchSchema = z.object({
  name: z.string().trim().min(2, "Укажите название СТО").max(160),
  city: z.string().trim().max(120).optional(),
  prefix,
  organizationId: z.string().optional(),
  organizationName: z.string().optional(),
  inn: z.string().optional(),
});

async function ownCompany(tx: Tx, companyId: string, userId: string) {
  const company = await tx.company.findFirst({
    where: { id: companyId, platformBlockedAt: null, memberships: { some: { userId, role: "OWNER", platformBlockedAt: null } } },
  });
  if (!company) throw new UserError("Управление холдингом доступно владельцу СТО");
  return company;
}

async function ownHolding(tx: Tx, companyId: string, userId: string) {
  const company = await ownCompany(tx, companyId, userId);
  const holding = await tx.holding.findFirst({ where: { id: company.holdingId ?? "", ownerId: userId } });
  if (!holding) throw new UserError("Холдинг не найден");
  await tx.$queryRaw`SELECT id FROM "Holding" WHERE id = ${holding.id} FOR UPDATE`;
  await tx.$executeRaw`SELECT offline_assert_cloud_writable(${companyId})`;
  return { company, holding };
}

export async function createHolding(companyId: string, userId: string, input: unknown) {
  const data = z.object({ name: holdingName, prefix }).parse(input);
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx, companyId);
    const company = await ownCompany(tx, companyId, userId);
    if (company.holdingId) throw new UserError("Эта СТО уже входит в холдинг");
    // Serialize creation if the owner manages several separate workshops.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`;
    if (await tx.holding.findUnique({ where: { ownerId: userId } })) {
      throw new UserError("У владельца уже есть холдинг. Откройте настройки одного из его филиалов");
    }
    const holding = await tx.holding.create({ data: { name: data.name, ownerId: userId } });
    await tx.company.update({ where: { id: companyId }, data: { holdingId: holding.id, branchPrefix: data.prefix } });
    return holding;
  });
}

export async function createHoldingBranch(companyId: string, userId: string, input: unknown) {
  const data = branchSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const { company, holding } = await ownHolding(tx, companyId, userId);
    if (await tx.company.findUnique({ where: { holdingId_branchPrefix: { holdingId: holding.id, branchPrefix: data.prefix } } })) {
      throw new UserError("Префикс уже занят другим филиалом");
    }
    const source = data.organizationId ? await tx.organization.findFirst({
      where: { id: data.organizationId, company: { holdingId: holding.id, platformBlockedAt: null } },
    }) : null;
    if (data.organizationId && !source) throw new UserError("Выберите юрлицо этого холдинга");
    const organization = source
      ? { name: source.name, inn: source.inn, kpp: source.kpp, ogrn: source.ogrn, address: source.address, phone: source.phone }
      : organizationSchema.parse({ name: data.organizationName, inn: data.inn });
    const holdingEntityKey = source?.holdingEntityKey ?? randomUUID();
    if (source && !source.holdingEntityKey) {
      await tx.organization.update({ where: { id: source.id }, data: { holdingEntityKey } });
    }

    return tx.company.create({ data: {
      holdingId: holding.id, branchPrefix: data.prefix, name: data.name, city: data.city || null,
      utcOffset: company.utcOffset, dayStart: company.dayStart, dayEnd: company.dayEnd,
      memberships: { create: { userId, role: "OWNER" } },
      organizations: { create: { ...organization, holdingEntityKey } },
      cashboxes: { create: [{ name: "Касса", kind: "CASH" }, { name: "Расчётный счёт", kind: "BANK" }] },
      workplaces: { create: [{ name: "Пост 1", position: 0 }, { name: "Пост 2", position: 1 }] },
    } });
  });
}

export function holdingOverview(companyId: string, userId: string) {
  return prisma.holding.findFirst({
    where: {
      ownerId: userId,
      branches: { some: { id: companyId, memberships: { some: { userId, role: "OWNER", platformBlockedAt: null } } } },
    },
    include: { branches: {
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true, name: true, city: true, branchPrefix: true, platformBlockedAt: true,
        organizations: { orderBy: { name: "asc" }, select: { id: true, name: true, inn: true, holdingEntityKey: true } },
        employees: {
          orderBy: [{ name: "asc" }, { id: "asc" }],
          select: { id: true, name: true, position: true, holdingStaffKey: true, holdingUnassignedAt: true, active: true, firedAt: true },
        },
      },
    } },
  });
}

export async function assignHoldingEmployee(companyId: string, userId: string, employeeId: string, targetIds: string[]) {
  const targets = new Set(targetIds);
  if (!targets.size) throw new UserError("Выберите хотя бы один филиал");
  return prisma.$transaction(async (tx) => {
    const { holding } = await ownHolding(tx, companyId, userId);
    const branches = await tx.company.findMany({ where: { holdingId: holding.id }, select: { id: true, platformBlockedAt: true } });
    const available = new Set(branches.filter((branch) => !branch.platformBlockedAt).map(({ id }) => id));
    const branchIds = branches.map(({ id }) => id);
    if ([...targets].some((id) => !available.has(id))) {
      throw new UserError("Выберите действующие филиалы этого холдинга");
    }
    const source = await tx.employee.findFirst({ where: { id: employeeId, companyId: { in: branchIds } } });
    if (!source || !available.has(source.companyId) || !isWorking(source)) throw new UserError("Действующий сотрудник холдинга не найден");
    const key = source.holdingStaffKey ?? randomUUID();
    const cards = source.holdingStaffKey
      ? await tx.employee.findMany({ where: { companyId: { in: branchIds }, holdingStaffKey: key } })
      : [source];
    const byBranch = new Map(cards.map((card) => [card.companyId, card]));

    for (const card of cards) {
      if (!available.has(card.companyId)) continue;
      const active = targets.has(card.companyId);
      if (active && !isWorking({ ...card, holdingUnassignedAt: null })) {
        throw new UserError("В выбранном филиале сотрудник уволен. Сначала восстановите его в карточке сотрудника");
      }
      if (card.holdingStaffKey === key && (card.holdingUnassignedAt === null) === active) continue;
      await tx.employee.update({ where: { id: card.id }, data: {
        holdingStaffKey: key, holdingUnassignedAt: active ? null : new Date(),
      } });
    }
    for (const target of targets) {
      if (byBranch.has(target)) continue;
      await tx.employee.create({ data: {
        companyId: target, holdingStaffKey: key, name: source.name, kind: source.kind, position: source.position,
        phone: source.phone,
      } });
    }
  });
}
