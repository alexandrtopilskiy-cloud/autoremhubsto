import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { hashPassword, verifyPassword } from "../auth-core";
import { NotFoundError, UserError } from "../errors";
import { parsePermissions, PRESETS } from "../permissions";
import { ownEmployee } from "../tenant";
import { memberAccountRestriction } from "../roles";

const optText = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null));
const optDate = z
  .union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Неверная дата")])
  .optional()
  .transform((v) => (v ? new Date(`${v}T00:00:00Z`) : null));

export const EMPLOYEE_KINDS = [
  { value: "MANAGER", label: "Менеджеры", one: "менеджер" },
  { value: "EXECUTOR", label: "Исполнители", one: "исполнитель" },
] as const;

/** Карточка сотрудника: справочные данные и даты работы. Проценты задаются отдельно (updatePayScheme). */
export const employeeSchema = z.object({
  kind: z.enum(["MANAGER", "EXECUTOR"]).optional(),
  name: z.string().trim().min(2, "Укажите ФИО сотрудника"),
  position: optText,
  phone: optText,
  address: optText,
  passportSeries: z
    .string()
    .trim()
    .optional()
    .transform((v) => v?.replace(/\s+/g, "") || null)
    .refine((v) => v === null || /^\d{4}$/.test(v), "Серия паспорта — 4 цифры"),
  passportNumber: z
    .string()
    .trim()
    .optional()
    .transform((v) => v?.replace(/\s+/g, "") || null)
    .refine((v) => v === null || /^\d{6}$/.test(v), "Номер паспорта — 6 цифр"),
  hiredAt: optDate,
  firedAt: optDate,
});

/** Уволенный с наступившей даты не выбирается в новых документах. */
const withActive = <T extends { firedAt: Date | null }>(d: T) => ({ ...d, active: !d.firedAt || d.firedAt > new Date() });

/** Работает ли сотрудник сегодня: дата увольнения не наступила. */
export const isWorking = (e: { active: boolean; firedAt: Date | null; holdingUnassignedAt?: Date | null }) => !e.holdingUnassignedAt && e.active && (!e.firedAt || e.firedAt > new Date());

export function listAllEmployees(companyId: string, kind?: "MANAGER" | "EXECUTOR") {
  return prisma.employee.findMany({
    where: { companyId, ...(kind && { kind }) },
    include: { user: { select: { email: true } } },
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
}

export async function createEmployee(companyId: string, input: unknown) {
  const { workPercent, salesPercent, ...rest } = input as Record<string, unknown>;
  const data = withActive(employeeSchema.parse(rest));
  const pct = (v: unknown) => Math.min(100, Math.max(0, Math.trunc(Number(v) || 0)));
  return prisma.employee.create({ data: { ...data, workPercent: pct(workPercent), salesPercent: pct(salesPercent), companyId } });
}

export async function updateEmployee(companyId: string, id: string, input: unknown) {
  await ownEmployee(prisma, companyId, id);
  const data: Omit<ReturnType<typeof withActive>, "kind"> & { kind?: ReturnType<typeof withActive>["kind"] } = withActive(employeeSchema.parse(input));
  delete data.kind;
  return prisma.employee.update({ where: { id }, data });
}

/** Связывает пользователя (логин) с менеджером из справочника сотрудников; пустой employeeId снимает связь. */
export async function linkMemberEmployee(companyId: string, membershipId: string, employeeId: string) {
  const m = await prisma.membership.findFirst({ where: { id: membershipId, companyId } });
  if (!m) throw new UserError("Пользователь не найден");
  return prisma.$transaction(async (tx) => {
    await tx.employee.updateMany({ where: { companyId, userId: m.userId }, data: { userId: null } });
    if (employeeId) {
      const e = await ownEmployee(tx, companyId, employeeId);
      if (e.kind !== "MANAGER") throw new UserError("Связать с логином можно только менеджера");
      await tx.employee.update({ where: { id: e.id }, data: { userId: m.userId } });
    }
  });
}

export const memberSchema = z.object({
  email: z.string().trim().toLowerCase().email("Неверный email"),
  name: z.string().trim().min(2, "Укажите имя"),
  password: z.string().optional(),
  role: z.string().min(1, "Выберите роль"),
});

const BUILT_IN = ["ADMIN", "MANAGER", "MECHANIC"] as const;

/** Роль из формы: встроенная (ADMIN, MANAGER, MECHANIC) или своя роль СТО как «custom:<id>». */
async function resolveRole(db: Prisma.TransactionClient | typeof prisma, companyId: string, value: unknown) {
  const v = String(value ?? "");
  if ((BUILT_IN as readonly string[]).includes(v)) return { role: v as (typeof BUILT_IN)[number], customRoleId: null };
  if (v.startsWith("custom:")) {
    const r = await db.companyRole.findFirst({ where: { id: v.slice(7), companyId } });
    if (r) return { role: "MANAGER" as const, customRoleId: r.id };
  }
  throw new UserError("Выберите роль");
}

export function listMembers(companyId: string) {
  return prisma.membership.findMany({
    where: { companyId },
    include: { user: { select: { id: true, name: true, email: true, _count: { select: { memberships: true } } } }, customRole: true },
    orderBy: { createdAt: "asc" },
  });
}

/**
 * Даёт пользователю доступ к СТО. Новый пользователь создаётся с заданным паролем;
 * уже существующий (работает в другой СТО) просто получает доступ, его пароль не меняется.
 */
export async function addMember(companyId: string, input: unknown) {
  const data = memberSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const role = await resolveRole(tx, companyId, data.role);
    let user = await tx.user.findUnique({ where: { email: data.email } });
    if (!user) {
      if (!data.password || data.password.length < 8) throw new UserError("Задайте пароль не короче 8 символов");
      user = await tx.user.create({
        data: { email: data.email, name: data.name, passwordHash: await hashPassword(newPassword.parse(data.password)) },
      });
    }
    const exists = await tx.membership.findUnique({ where: { userId_companyId: { userId: user.id, companyId } } });
    if (exists) throw new UserError("У этого пользователя уже есть доступ к СТО");
    return tx.membership.create({ data: { userId: user.id, companyId, ...role } });
  });
}

async function ownMembership(companyId: string, id: string, actorUserId: string) {
  const m = await prisma.membership.findFirst({ where: { id, companyId } });
  if (!m) throw new UserError("Пользователь не найден");
  if (m.userId === actorUserId) throw new UserError("Нельзя менять собственный доступ");
  if (m.role === "OWNER") throw new UserError("Доступ владельца менять нельзя");
  return m;
}

const newPassword = z.string().min(8, "Пароль не короче 8 символов")
  .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Пароль должен занимать не более 72 байт");

async function editableAccount(tx: Prisma.TransactionClient, companyId: string, membershipId: string, actorUserId: string) {
  const member = await tx.membership.findFirst({
    where: { id: membershipId, companyId },
    include: { user: { select: { id: true, passwordHash: true, _count: { select: { memberships: true } } } } },
  });
  if (!member) throw new UserError("Пользователь не найден");
  if (member.userId !== actorUserId) {
    const actor = member.role === "ADMIN"
      ? await tx.membership.findUnique({ where: { userId_companyId: { userId: actorUserId, companyId } }, select: { role: true } })
      : null;
    const restriction = memberAccountRestriction(actor?.role, member.role, member.user._count.memberships);
    if (restriction) throw new UserError(restriction);
  }
  return member;
}

export async function renameMemberAccount(companyId: string, actorId: string, membershipId: string, input: unknown) {
  const name = memberSchema.shape.name.max(160, "ФИО не длиннее 160 символов").parse(input);
  await prisma.$transaction(async (tx) => {
    const member = await editableAccount(tx, companyId, membershipId, actorId);
    await tx.user.update({ where: { id: member.userId }, data: { name } });
  });
}

export async function changeMemberPassword(companyId: string, actorId: string, membershipId: string, input: unknown) {
  const data = z.object({ password: newPassword, confirmPassword: z.string(), currentPassword: z.string().optional() })
    .refine((value) => value.password === value.confirmPassword, "Пароли не совпадают").parse(input);
  const passwordHash = await hashPassword(data.password);
  await prisma.$transaction(async (tx) => {
    const member = await editableAccount(tx, companyId, membershipId, actorId);
    if (member.userId === actorId && (!data.currentPassword || !await verifyPassword(data.currentPassword, member.user.passwordHash))) {
      throw new UserError("Текущий пароль введён неверно");
    }
    const updated = await tx.user.updateMany({
      where: { id: member.userId, passwordHash: member.user.passwordHash }, data: { passwordHash },
    });
    if (!updated.count) throw new UserError("Пароль уже изменился. Обновите страницу");
    await tx.session.deleteMany({ where: { userId: member.userId } });
  });
}

export async function setMemberRole(companyId: string, actorUserId: string, id: string, role: unknown) {
  await ownMembership(companyId, id, actorUserId);
  return prisma.membership.update({ where: { id }, data: await resolveRole(prisma, companyId, role) });
}

/** Отзывает доступ и завершает сессии пользователя в этой СТО. */
export async function removeMember(companyId: string, actorUserId: string, id: string) {
  const m = await ownMembership(companyId, id, actorUserId);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT offline_assert_cloud_writable(${companyId})`;
    const reserve = await tx.offlineReserve.findUnique({ where: { companyId } });
    if (reserve?.masterMembershipId === m.id) throw new UserError("Сначала смените или снимите мастера в настройках СТО");
    await tx.session.deleteMany({ where: { userId: m.userId, companyId } });
    await tx.membership.delete({ where: { id } });
  });
}

// --- 8.7 свои роли ---

export const companyRoleSchema = z.object({ name: z.string().trim().min(2, "Укажите название роли") });

export function listRoles(companyId: string) {
  return prisma.companyRole.findMany({ where: { companyId }, include: { _count: { select: { members: true } } }, orderBy: { name: "asc" } });
}

/** Новая роль начинается с прав механика: доступ расширяют явно. */
export async function createRole(companyId: string, input: unknown) {
  const { name } = companyRoleSchema.parse(input);
  if (await prisma.companyRole.findFirst({ where: { companyId, name } })) throw new UserError("Роль с таким названием уже есть");
  return prisma.companyRole.create({ data: { companyId, name, permissions: PRESETS.MECHANIC } });
}

async function ownRole(companyId: string, id: string) {
  const r = await prisma.companyRole.findFirst({ where: { id, companyId } });
  if (!r) throw new NotFoundError("Роль");
  return r;
}

export async function updateRole(companyId: string, id: string, input: { name: unknown; permissions: unknown }) {
  await ownRole(companyId, id);
  const { name } = companyRoleSchema.parse({ name: input.name });
  if (await prisma.companyRole.findFirst({ where: { companyId, name, id: { not: id } } })) throw new UserError("Роль с таким названием уже есть");
  return prisma.companyRole.update({ where: { id }, data: { name, permissions: parsePermissions(input.permissions) } });
}

export async function deleteRole(companyId: string, id: string) {
  await ownRole(companyId, id);
  if (await prisma.membership.count({ where: { customRoleId: id } })) throw new UserError("Роль назначена пользователям. Сначала смените им роль.");
  await prisma.companyRole.delete({ where: { id } });
}
