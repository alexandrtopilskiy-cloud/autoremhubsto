import type { Role } from "@prisma/client";

export const ROLES: { value: Role; label: string }[] = [
  { value: "OWNER", label: "Владелец" },
  { value: "ADMIN", label: "Администратор" },
  { value: "MANAGER", label: "Менеджер" },
  { value: "MECHANIC", label: "Механик" },
];

export const roleLabel = (r: Role) => ROLES.find((x) => x.value === r)?.label ?? r;

export function memberAccountRestriction(actorRole: Role | undefined, targetRole: Role, memberships: number) {
  if (targetRole === "OWNER") return "Владелец меняет данные своего аккаунта самостоятельно";
  if (memberships > 1) return "Пользователь с доступом к нескольким СТО меняет данные своего аккаунта самостоятельно";
  if (targetRole === "ADMIN" && actorRole !== "OWNER") return "Данные администратора может изменить владелец СТО";
  return null;
}
