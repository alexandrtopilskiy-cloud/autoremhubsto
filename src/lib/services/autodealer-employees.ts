import { Prisma, type EmployeeKind } from "@prisma/client";
import { prisma } from "../db";
import { UserError } from "../errors";
import { lockReserve } from "./offline-reserve";

type SourceEmployee = {
  source_id: string;
  name: string;
  organization: string;
  hired_on: string | null;
  terminated_on: string | null;
  roles: string[];
  operational_role: EmployeeKind | null;
  position?: string | null;
  phone?: string | null;
  address?: string | null;
  passport_series?: string | null;
  passport_number?: string | null;
};

export type EmployeeImportReport = {
  sourceOrganization: string;
  total: number;
  created: number;
  updated: number;
  errors: { row: number; message: string }[];
  saved: boolean;
};

const key = (v: string) => v.trim().toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/\s+/g, " ");
const date = (v: string | null, label: string, row: number, errors: EmployeeImportReport["errors"]) => {
  if (v === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    errors.push({ row, message: `Неверная дата «${label}»` });
    return null;
  }
  const d = new Date(`${v}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    errors.push({ row, message: `Неверная дата «${label}»` });
    return null;
  }
  return d;
};

export function parseAutodealerEmployees(buffer: Buffer): { employees: SourceEmployee[]; errors: EmployeeImportReport["errors"] } {
  let raw: unknown;
  try { raw = JSON.parse(buffer.toString("utf8")); }
  catch { throw new UserError("Файл должен содержать корректный JSON справочника сотрудников"); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new UserError("Неверный формат файла сотрудников");
  const doc = raw as Record<string, unknown>;
  if (doc.format !== "autodealer-employees-v1" || !Array.isArray(doc.employees))
    throw new UserError("Ожидается один файл справочника сотрудников формата autodealer-employees-v1");
  if (doc.employees.length > 5000 || doc.employees.length === 0) throw new UserError("Файл должен содержать от 1 до 5000 сотрудников");
  const errors: EmployeeImportReport["errors"] = [];
  const ids = new Set<string>();
  const employees = doc.employees as SourceEmployee[];
  employees.forEach((e, i) => {
    const row = i + 1;
    if (!e || typeof e !== "object" || Array.isArray(e)) { errors.push({ row, message: "Неверная запись" }); return; }
    if (typeof e.source_id !== "string" || !e.source_id.trim()) errors.push({ row, message: "Нет ID сотрудника АвтоДилера" });
    else if (ids.has(e.source_id)) errors.push({ row, message: "Повторяется ID сотрудника" });
    else ids.add(e.source_id);
    if (typeof e.name !== "string" || e.name.trim().length < 2) errors.push({ row, message: "Не указано ФИО" });
    if (typeof e.organization !== "string" || !e.organization.trim()) errors.push({ row, message: "Не указано предприятие" });
    if (e.operational_role !== "MANAGER" && e.operational_role !== "EXECUTOR")
      errors.push({ row, message: "Укажите operational_role: MANAGER (менеджер) или EXECUTOR (исполнитель)" });
    if (!Array.isArray(e.roles) || !e.roles.every((r) => typeof r === "string")) errors.push({ row, message: "roles должен быть массивом строк" });
    for (const [field, value] of [["hired_on", e.hired_on], ["terminated_on", e.terminated_on]] as const) {
      if (value !== null && typeof value !== "string") errors.push({ row, message: `${field}: ожидается дата или null` });
      else if (typeof value === "string") date(value, field, row, errors);
    }
    for (const field of ["position", "phone", "address", "passport_series", "passport_number"] as const)
      if (e[field] !== undefined && e[field] !== null && typeof e[field] !== "string") errors.push({ row, message: `${field}: ожидается строка или null` });
    if (typeof e.hired_on === "string" && typeof e.terminated_on === "string" && e.hired_on > e.terminated_on)
      errors.push({ row, message: "Дата увольнения раньше даты приёма" });
  });
  return { employees, errors };
}

export async function importAutodealerEmployees(companyId: string, buffer: Buffer, save: boolean): Promise<EmployeeImportReport> {
  const { employees, errors } = parseAutodealerEmployees(buffer);
  const organizations = new Set(employees.map((e) => typeof e?.organization === "string" ? key(e.organization) : ""));
  if (organizations.size !== 1) errors.push({ row: 0, message: "В одном файле сотрудники разных предприятий" });
  const report: EmployeeImportReport = {
    sourceOrganization: employees[0]?.organization || "", total: employees.length, created: 0, updated: 0, errors, saved: false,
  };
  if (errors.length) return report;

  const process = async (tx: Prisma.TransactionClient) => {
    if (save) await lockReserve(tx, companyId);
    if (save) await tx.$queryRaw`SELECT set_config('sto.platform_company', ${companyId}, true)`;
    const company = await tx.company.findUnique({ where: { id: companyId }, select: { id: true, platformBlockedAt: true } });
    if (!company) throw new UserError("СТО не найдена");
    if (company.platformBlockedAt) throw new UserError("СТО заблокирована");
    const existing = await tx.employee.findMany({ where: { companyId }, select: { id: true, name: true, autodealerId: true } });
    const claimed = new Set<string>();
    for (const [i, e] of employees.entries()) {
      const byId = existing.filter((x) => x.autodealerId === e.source_id);
      const byName = existing.filter((x) => !x.autodealerId && key(x.name) === key(e.name));
      const prefix = existing.filter((x) => !x.autodealerId && key(x.name).startsWith(`${key(e.name)} `));
      const matches = byId.length ? byId : byName.length ? byName : prefix;
      if (matches.length > 1 || (matches.length === 1 && claimed.has(matches[0].id))) {
        report.errors.push({ row: i + 1, message: "Несколько возможных совпадений; уточните ФИО в файле или карточке СТО" });
        continue;
      }
      const match = matches[0];
      if (match) claimed.add(match.id);
      if (match) report.updated++; else report.created++;
    }
    if (report.errors.length || !save) return;
    const today = new Date().toISOString().slice(0, 10);
    // Повторная загрузка обновляет запись по ID источника; чужие поля оплаты и логин не затрагиваются.
    for (const e of employees) {
      const match = existing.find((x) => x.autodealerId === e.source_id)
        ?? existing.find((x) => !x.autodealerId && key(x.name) === key(e.name))
        ?? existing.find((x) => !x.autodealerId && key(x.name).startsWith(`${key(e.name)} `));
      const hiredAt = date(e.hired_on, "приёма", 0, report.errors);
      const firedAt = date(e.terminated_on, "увольнения", 0, report.errors);
      const data = {
        autodealerId: e.source_id,
        autodealerRoles: e.roles,
        kind: e.operational_role as EmployeeKind,
        hiredAt, firedAt, active: !e.terminated_on || e.terminated_on > today,
        ...(e.position && { position: e.position }),
        ...(e.phone && { phone: e.phone }),
        ...(e.address && { address: e.address }),
        ...(e.passport_series && { passportSeries: e.passport_series }),
        ...(e.passport_number && { passportNumber: e.passport_number }),
      };
      if (match) await tx.employee.update({ where: { id: match.id }, data });
      else await tx.employee.create({ data: { ...data, companyId, name: e.name.trim() } });
    }
    report.saved = true;
  };
  await prisma.$transaction(process, { timeout: 60000 });
  return report;
}
