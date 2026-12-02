import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { UserError } from "../errors";
import { ownClient } from "../tenant";
import { formatDate, orderNo, vehicleTitle } from "../format";
import { ORDER_PROGRESS, orderProgress } from "../order-progress";
import { totalsOf } from "./orders";

export const CLIENT_STAT_COLUMNS = {
  order: "ЗН",
  started: "Дата начала ремонта",
  closed: "Дата окончания ремонта",
  works: "Сумма работ",
  items: "Сумма ЗЧ",
  total: "Сумма итого",
  discount: "Сумма скидки",
  vehicle: "Автомобиль",
  status: "Статус",
  paid: "Оплачено",
  due: "К оплате",
  mileage: "Пробег",
  manager: "Ответственный",
  reason: "Причина обращения",
  comment: "Комментарий",
} as const;

export type ClientStatColumn = keyof typeof CLIENT_STAT_COLUMNS;
const columns = Object.keys(CLIENT_STAT_COLUMNS) as ClientStatColumn[];
const defaults: ClientStatColumn[] = ["order", "started", "closed", "works", "items", "total", "discount"];
const perPage = 50;
export const STAT_MONEY = ["works", "items", "total", "discount", "paid", "due"] as const;
const emptySums = () => ({ works: 0, items: 0, total: 0, discount: 0, paid: 0, due: 0 });

export function statisticsFilters(params: Record<string, string | string[] | undefined>) {
  const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] ?? "" : value ?? "";
  const vehicle = params.vehicle;
  return { from: first(params.from), to: first(params.to), vehicleIds: [...new Set(typeof vehicle === "string" ? [vehicle] : vehicle ?? [])] };
}
const oneDay = 86400000;

const timeZone = new Intl.DateTimeFormat("en", { timeZone: "Europe/Moscow", timeZoneName: "longOffset" });
function calendarDay(value: string, next = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const utc = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(utc.valueOf()) || utc.toISOString().slice(0, 10) !== value) return null;
  const day = next ? new Date(utc.valueOf() + oneDay).toISOString().split("T")[0] : value;
  const local = new Date(`${day}T00:00:00+03:00`);
  const offset = timeZone.formatToParts(local).find((part) => part.type === "timeZoneName")?.value.slice(3) || "+00:00";
  return new Date(`${day}T00:00:00${offset}`);
}

export async function clientStatColumns(companyId: string, userId: string): Promise<ClientStatColumn[]> {
  const member = await prisma.membership.findUnique({
    where: { userId_companyId: { userId, companyId } },
    select: { clientStatsPreference: { select: { columns: true } } },
  });
  const stored = member?.clientStatsPreference?.columns;
  const selected = stored ? columns.filter((column) => (stored.includes(column) || (column === "status" && stored.includes("stage")))) : [];
  return selected.length ? selected : defaults;
}

export async function saveClientStatColumns(companyId: string, userId: string, input: FormDataEntryValue[], reset = false) {
  const selected = reset ? defaults : columns.filter((column) => input.includes(column));
  if (!selected.length) throw new UserError("Выберите хотя бы один столбец");
  const member = await prisma.membership.findUnique({
    where: { userId_companyId: { userId, companyId } }, select: { id: true },
  });
  if (!member) throw new UserError("Пользователь не входит в эту СТО");
  await prisma.clientStatsPreference.upsert({
    where: { membershipId: member.id },
    create: { membershipId: member.id, columns: selected },
    update: { columns: selected },
  });
}

export async function clientStatistics(companyId: string, clientId: string, filter: {
  from: string; to: string; vehicleIds: string[]; page?: number;
}) {
  const client = await ownClient(prisma, companyId, clientId);
  const start = filter.from ? calendarDay(filter.from) : null;
  const end = filter.to ? calendarDay(filter.to, true) : null;
  let error: string | undefined;
  if ((filter.from && !start) || (filter.to && !end)) error = "Проверьте даты периода";
  else if (start && end && start >= end) error = "Дата окончания периода должна быть не раньше даты начала";
  if (error) return { client, rows: [], sums: emptySums(), total: 0, page: 1, pages: 1, error };

  const where: Prisma.WorkOrderWhereInput = { companyId, clientId };
  if (start || end) where.acceptedAt = { gte: start ?? undefined, lt: end ?? undefined };
  if (filter.vehicleIds.length) where.vehicleId = { in: filter.vehicleIds };
  const orders = await prisma.workOrder.findMany({
    where,
    orderBy: [{ acceptedAt: "desc" }, { id: "desc" }],
    select: {
      id: true, number: true, numberPrefix: true, acceptedAt: true, closedAt: true, status: true,
      mileage: true, reason: true, comment: true,
      vehicle: { select: { make: true, model: true, year: true, plate: true } },
      manager: { select: { name: true } },
      appointments: { select: { startAt: true, endAt: true, stage: true } },
      works: { select: { normHours: true, price: true, discount: true, discountSum: true } },
      items: { select: { qty: true, price: true, discount: true, discountSum: true } },
      payments: { select: { amount: true } },
    },
  });
  const rows = orders.map(({ works, items, payments, ...order }) => {
    const totals = totalsOf({ works, items, payments });
    const grossWorks = works.reduce((sum, work) => sum + Math.round(Number(work.normHours) * work.price), 0);
    const grossItems = items.reduce((sum, item) => sum + Math.round(Number(item.qty) * item.price), 0);
    return { ...order, totals, discount: grossWorks + grossItems - totals.total };
  });
  const sums = emptySums();
  for (const row of rows) {
    for (const key of STAT_MONEY) sums[key] += key === "discount" ? row.discount : row.totals[key];
  }
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(pages, Math.max(1, filter.page ?? 1));
  return { client, rows: filter.page === undefined ? rows : rows.slice((page - 1) * perPage, page * perPage), sums, total, page, pages, error };
}


type StatisticsRow = Awaited<ReturnType<typeof clientStatistics>>["rows"][number];

export function statisticCells(order: StatisticsRow, now: Date, branchPrefix?: string | null): Record<ClientStatColumn, string | number | null> {
  return {
    order: orderNo(order.number, order.numberPrefix, branchPrefix), started: formatDate(order.acceptedAt), closed: formatDate(order.closedAt),
    works: order.totals.works, items: order.totals.items, total: order.totals.total, discount: order.discount,
    vehicle: order.vehicle ? vehicleTitle(order.vehicle) : null, status: ORDER_PROGRESS[orderProgress(order, now)],
    paid: order.totals.paid, due: order.totals.due, mileage: order.mileage, manager: order.manager?.name ?? null,
    reason: order.reason, comment: order.comment,
  };
}

export function statisticTotals(columns: ClientStatColumn[], sums: ReturnType<typeof emptySums>) {
  const labelColumn = columns.find((key) => !(key in sums));
  return columns.map((key) => key in sums ? sums[key as keyof typeof sums] : key === labelColumn ? "ИТОГО" : null);
}
