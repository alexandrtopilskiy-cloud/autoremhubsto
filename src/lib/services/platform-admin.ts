import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { hashPassword, verifyPassword } from "../auth-core";
import { prisma } from "../db";
import { UserError } from "../errors";
import { lockReserve } from "./offline-reserve";

export const WORKSHOPS_PATH = "/app/developer/workshops";

export function listPlatformWorkshops() {
  return prisma.company.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: {
      id: true, name: true, city: true, createdAt: true, platformBlockedAt: true,
      _count: { select: { memberships: true, workOrders: true } },
    },
  });
}

export function getPlatformWorkshop(id: string) {
  return prisma.company.findUnique({
    where: { id },
    select: {
      id: true, name: true, city: true, createdAt: true, platformBlockedAt: true,
      organizations: { orderBy: { name: "asc" }, select: { name: true, inn: true } },
      _count: { select: { clients: true, workOrders: true, attachments: true } },
      memberships: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true, role: true, createdAt: true, platformBlockedAt: true,
          customRole: { select: { name: true } },
          user: { select: { id: true, name: true, email: true, _count: { select: { memberships: true } } } },
        },
      },
    },
  });
}

export function changeWorkshopBlock(companyId: string, blocked: boolean) {
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx, companyId);
    await authorizeCompanyWrite(tx, companyId);
    await tx.company.update({ where: { id: companyId }, data: { platformBlockedAt: blocked ? new Date() : null } });
    if (blocked) await tx.session.deleteMany({ where: { companyId } });
  });
}

async function authorizeCompanyWrite(tx: Prisma.TransactionClient, companyId: string) {
  await tx.$queryRaw`SELECT set_config('sto.platform_company', ${companyId}, true)`;
}

export function changeWorkshopMemberBlock(companyId: string, membershipId: string, actorId: string, blocked: boolean) {
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx, companyId);
    const member = await tx.membership.findFirst({ where: { id: membershipId, companyId }, select: { userId: true } });
    if (!member) throw new UserError("Аккаунт в этой СТО не найден");
    if (member.userId === actorId) throw new UserError("Собственный аккаунт заблокировать нельзя");
    await authorizeCompanyWrite(tx, companyId);
    await tx.membership.update({ where: { id: membershipId }, data: { platformBlockedAt: blocked ? new Date() : null } });
    if (blocked) await tx.session.deleteMany({ where: { companyId, userId: member.userId } });
  });
}

export async function confirmPlatformPassword(actorId: string, password: FormDataEntryValue | null) {
  const account = await prisma.user.findUnique({ where: { id: actorId }, select: { passwordHash: true } });
  if (typeof password !== "string" || !password || !account || !await verifyPassword(password, account.passwordHash)) {
    throw new UserError("Ваш текущий пароль введён неверно");
  }
}

const resetPasswordInput = z.object({
  password: z.string().min(8, "Пароль не короче 8 символов")
    .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Пароль должен занимать не более 72 байт"),
  confirmPassword: z.string(),
}).refine((value) => value.password === value.confirmPassword, "Пароли не совпадают");

export async function resetWorkshopMemberPassword(companyId: string, membershipId: string, actorId: string, input: unknown) {
  const { password } = resetPasswordInput.parse(input);
  const passwordHash = await hashPassword(password);
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx, companyId);
    const member = await tx.membership.findFirst({ where: { id: membershipId, companyId }, select: { userId: true } });
    if (!member) throw new UserError("Аккаунт в этой СТО не найден");
    if (member.userId === actorId) throw new UserError("Смените свой пароль в разделе «Мой аккаунт»");
    await tx.user.update({ where: { id: member.userId }, data: { passwordHash } });
    await tx.session.deleteMany({ where: { userId: member.userId } });
  });
}

export async function deletePlatformWorkshop(companyId: string) {
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx, companyId);
    const company = await tx.company.findUnique({ where: { id: companyId }, select: { id: true } });
    if (!company) throw new UserError("СТО не найдена");
    await authorizeCompanyWrite(tx, companyId);
    const accounts = await tx.$queryRaw<{ id: string }[]>`
      SELECT u.id FROM "User" u JOIN "Membership" m ON m."userId" = u.id
      WHERE m."companyId" = ${companyId} ORDER BY u.id FOR UPDATE OF u
    `;
    // Closing a reserve permits its deletion and the membership cascade.
    await tx.offlineReserve.updateMany({ where: { companyId, phase: { not: "ONLINE" } }, data: { phase: "ONLINE" } });
    await tx.session.deleteMany({ where: { companyId } });
    await tx.company.delete({ where: { id: companyId } });
    await tx.user.deleteMany({
      where: { id: { in: accounts.map(({ id }) => id) }, platformAdmin: false, memberships: { none: {} } },
    });
  }, { timeout: 60_000 });
}
