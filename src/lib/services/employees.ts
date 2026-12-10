import { prisma } from "../db";

export function activeEmployeeWhere(companyId: string) {
  return { companyId, active: true, holdingUnassignedAt: null, OR: [{ firedAt: null }, { firedAt: { gt: new Date() } }] };
}

/** Работающие сотрудники для выбора в документах. */
export function listEmployees(companyId: string, kind?: "MANAGER" | "EXECUTOR") {
  return prisma.employee.findMany({ where: { ...activeEmployeeWhere(companyId), kind }, orderBy: { name: "asc" } });
}

export function listOrganizations(companyId: string) {
  return prisma.organization.findMany({ where: { companyId }, orderBy: { createdAt: "asc" } });
}
