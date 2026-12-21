import { z } from "zod";
import type { AppointmentStage, Prisma } from "@prisma/client";
import { prisma } from "../db";
import { contactCode } from "../client-codes";
import { createWithCode } from "./clients";
import { NotFoundError, UserError } from "../errors";
import { isDateStr, isTimeStr, localDate, localMinutes, localToUtc } from "../time";
import { ownClient, ownAssignedEmployee, ownVehicle } from "../tenant";
import { createOrder, lockEditableOrder } from "./orders";
import { assertLocalAppointment, checkBookingSlot, lockSchedule, saveOrderBooking, type BookingFields } from "./order-booking";
import { ARH_CLIENT, ARH_HELD, parseReservationDetails } from "./arh-reservation-details";
import { productionDisplayStage, productionSnapshot, localProductionInput } from "./arh-production-contract";
import { groupArhIntervals } from "./arh-schedule-display";

type Tx = Prisma.TransactionClient;

export const APPOINTMENT_STAGES: { value: AppointmentStage; label: string; color: string }[] = [
  { value: "NEW", label: "Новая", color: "bg-sky-100 border-sky-400 text-sky-900" },
  { value: "CONFIRMED", label: "Подтверждена", color: "bg-indigo-100 border-indigo-400 text-indigo-900" },
  { value: "IN_WORK", label: "В работе", color: "bg-amber-100 border-amber-400 text-amber-900" },
  { value: "DONE", label: "Выполнена", color: "bg-green-100 border-green-500 text-green-900" },
  { value: "CANCELLED", label: "Отказ", color: "bg-slate-100 border-slate-300 text-slate-500 line-through" },
];

export const appointmentStage = (s: AppointmentStage) => APPOINTMENT_STAGES.find((x) => x.value === s)!;

// --- посты ---

export function listWorkplaces(companyId: string, opts: { all?: boolean } = {}) {
  return prisma.workplace.findMany({
    where: { companyId, ...(opts.all ? {} : { active: true }) },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
  });
}

export const workplaceSchema = z.object({
  name: z.string().trim().min(1, "Укажите название поста"),
  active: z
    .union([z.boolean(), z.literal("on"), z.literal("")])
    .optional()
    .transform((v) => v === true || v === "on"),
});

export async function createWorkplace(companyId: string, input: unknown) {
  const data = workplaceSchema.parse({ active: true, ...(input as object) });
  const position = await prisma.workplace.count({ where: { companyId } });
  return prisma.workplace.create({ data: { ...data, companyId, position } });
}

export async function updateWorkplace(companyId: string, id: string, input: unknown) {
  if (!(await prisma.workplace.findFirst({ where: { id, companyId } }))) throw new NotFoundError("Пост");
  return prisma.workplace.update({ where: { id }, data: workplaceSchema.parse(input) });
}

// --- записи ---

const optId = z
  .string()
  .optional()
  .transform((v) => (v ? v : null));
const optText = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null));

export const appointmentSchema = z
  .object({
    workplaceId: z.string().min(1, "Выберите пост"),
    date: z.string().refine(isDateStr, "Укажите дату"),
    start: z.string().refine(isTimeStr, "Укажите время начала"),
    end: z.string().refine(isTimeStr, "Укажите время окончания"),
    endDate: z.string().refine((date) => !date || isDateStr(date), "Укажите дату окончания").optional(),
    clientId: optId,
    vehicleId: optId,
    contactName: optText,
    contactPhone: optText,
    reason: optText,
    amount: z.coerce.number().int().min(0).default(0),
    masterId: optId,
  })
  .refine((d) => d.clientId || d.contactName || d.contactPhone, { message: "Укажите клиента или имя и телефон" });

async function checkAppointment(
  tx: Tx,
  companyId: string,
  d: z.infer<typeof appointmentSchema>,
  selfId?: string,
  previousMasterId?: string | null,
): Promise<{ startAt: Date; endAt: Date }> {
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId } });
  if (d.clientId) await ownClient(tx, companyId, d.clientId);
  if (d.vehicleId) {
    const v = await ownVehicle(tx, companyId, d.vehicleId);
    if (d.clientId && v.clientId !== d.clientId) throw new UserError("Автомобиль принадлежит другому клиенту");
  }
  if (d.masterId && d.masterId !== previousMasterId) await ownAssignedEmployee(tx, companyId, d.masterId);
  const startAt = localToUtc(d.date, d.start, company.utcOffset);
  const endDate = d.endDate || d.date;
  const endAt = localToUtc(endDate, d.end, company.utcOffset);
  if (localDate(startAt, company.utcOffset) !== d.date || localDate(endAt, company.utcOffset) !== endDate) {
    throw new UserError("Проверьте даты записи");
  }
  await checkBookingSlot(tx, companyId, d.workplaceId, startAt, endAt, selfId);
  return { startAt, endAt };
}

function toData(d: z.infer<typeof appointmentSchema>) {
  return {
    workplaceId: d.workplaceId,
    clientId: d.clientId,
    vehicleId: d.vehicleId,
    contactName: d.contactName,
    contactPhone: d.contactPhone,
    reason: d.reason,
    amount: d.amount,
    masterId: d.masterId,
  };
}

export async function createAppointment(companyId: string, input: unknown) {
  const d = appointmentSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await lockSchedule(tx, companyId);
    const t = await checkAppointment(tx, companyId, d);
    return tx.appointment.create({ data: { ...toData(d), ...t, companyId } });
  });
}

async function ownAppointment(tx: Tx | typeof prisma, companyId: string, id: string) {
  const a = await tx.appointment.findFirst({ where: { id, companyId } });
  if (!a) throw new NotFoundError("Запись");
  return a;
}

export async function updateAppointment(companyId: string, id: string, input: unknown) {
  const d = appointmentSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const existing = await ownAppointment(tx, companyId, id);
    await assertLocalAppointment(tx, companyId, id);
    const order = existing.orderId ? await lockEditableOrder(tx, companyId, existing.orderId) : null;
    await lockSchedule(tx, companyId);
    await assertLocalAppointment(tx, companyId, id);
    const data = order ? { ...d, clientId: order.clientId, vehicleId: order.vehicleId } : d;
    const t = await checkAppointment(tx, companyId, data, id, existing.masterId);
    return tx.appointment.update({ where: { id }, data: { ...toData(data), ...t } });
  });
}

export async function setAppointmentStage(companyId: string, id: string, stage: AppointmentStage) {
  return prisma.$transaction(async (tx) => {
    const existing = await ownAppointment(tx, companyId, id);
    await assertLocalAppointment(tx, companyId, id);
    if (existing.orderId) await lockEditableOrder(tx, companyId, existing.orderId);
    await lockSchedule(tx, companyId);
    await assertLocalAppointment(tx, companyId, id);
    const a = await ownAppointment(tx, companyId, id);
    if (stage !== "CANCELLED" && a.stage === "CANCELLED") {
      await checkBookingSlot(tx, companyId, a.workplaceId, a.startAt, a.endAt, id);
    }
    return tx.appointment.update({ where: { id }, data: { stage } });
  });
}

export async function bookExistingOrder(companyId: string, orderId: string, booking: BookingFields, selection?: { clientId: string; vehicleId: string }, checkWorkday = false) {
  return prisma.$transaction(async (tx) => {
    const order = await lockEditableOrder(tx, companyId, orderId);
    if (selection && (order.clientId !== selection.clientId || order.vehicleId !== selection.vehicleId)) {
      throw new UserError("Заказ-наряд относится к другому клиенту или автомобилю");
    }
    return saveOrderBooking(tx, order, booking, { checkWorkday });
  });
}

export async function updateOrderAppointment(companyId: string, orderId: string, appointmentId: string, booking: BookingFields) {
  return prisma.$transaction(async (tx) => {
    const order = await lockEditableOrder(tx, companyId, orderId);
    return saveOrderBooking(tx, order, booking, { appointmentId });
  });
}

const rescheduleSchema = z.object({
  workplaceId: z.string().min(1),
  startAt: z.string().datetime(),
  endAt: z.string().datetime(),
  previous: z.object({ workplaceId: z.string(), startAt: z.string().datetime(), endAt: z.string().datetime() }),
});

export async function rescheduleAppointment(companyId: string, id: string, input: unknown, canEditOrders: boolean, copy = false) {
  const data = rescheduleSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const existing = await ownAppointment(tx, companyId, id);
    await assertLocalAppointment(tx, companyId, id);
    if (copy && !existing.orderId) throw new UserError("Копировать можно только запись заказ-наряда");
    if (existing.orderId) {
      if (!canEditOrders) throw new UserError("Недостаточно прав для изменения записи заказ-наряда");
      await lockEditableOrder(tx, companyId, existing.orderId);
    }
    await lockSchedule(tx, companyId);
    await assertLocalAppointment(tx, companyId, id);
    const current = await ownAppointment(tx, companyId, id);
    if (current.orderId !== existing.orderId || current.workplaceId !== data.previous.workplaceId ||
      current.startAt.toISOString() !== data.previous.startAt || current.endAt.toISOString() !== data.previous.endAt) {
      throw new UserError("Запись уже изменилась. Обновите календарь");
    }
    if (current.stage === "DONE" || current.stage === "CANCELLED") throw new UserError("Эту запись нельзя переместить");
    const startAt = new Date(data.startAt);
    const endAt = new Date(data.endAt);
    if (!await tx.workplace.findFirst({ where: { id: data.workplaceId, companyId, active: true } })) throw new UserError("Этот пост недоступен");
    await checkBookingSlot(tx, companyId, data.workplaceId, startAt, endAt, copy ? undefined : id);
    const slot = { workplaceId: data.workplaceId, startAt, endAt };
    if (copy) {
      const { orderId, clientId, vehicleId, contactName, contactPhone, reason, amount, masterId } = current;
      if (endAt.valueOf() - startAt.valueOf() !== current.endAt.valueOf() - current.startAt.valueOf()) {
        throw new UserError("При копировании длительность записи сохраняется");
      }
      return tx.appointment.create({
        data: { ...slot, companyId, orderId, clientId, vehicleId, contactName, contactPhone, reason, amount, masterId },
      });
    }
    return tx.appointment.update({ where: { id }, data: slot });
  });
}

export async function getAppointment(companyId: string, id: string) {
  await ownAppointment(prisma, companyId, id);
  return prisma.appointment.findUniqueOrThrow({
    where: { id },
    include: { workplace: true, client: { include: { vehicles: true } }, vehicle: true, master: true, order: { include: { appointments: { select: { startAt: true, endAt: true, stage: true } } } } },
  });
}

export function listAppointments(companyId: string, from: Date, to: Date, f: { workplaceId?: string; stage?: AppointmentStage } = {}) {
  return prisma.appointment.findMany({
    where: {
      companyId,
      startAt: { lt: to },
      endAt: { gt: from },
      ...(f.workplaceId ? { workplaceId: f.workplaceId } : {}),
      ...(f.stage ? { stage: f.stage } : {}),
    },
    include: { workplace: true, client: true, vehicle: true, master: true, order: { select: { id: true, number: true, numberPrefix: true, status: true } } },
    orderBy: { startAt: "asc" },
  });
}

export const arhHoldStage = { label: ARH_HELD, color: "bg-orange-200 border-orange-600 text-orange-950" };
export const arhReadyStage = { label: "Готова к выдаче", color: "bg-violet-100 border-violet-500 text-violet-900" };
export function displayedAppointmentStage(a: { stage: AppointmentStage; arhReservationId?: string | null; productionStage?: number | null }) {
  if (a.productionStage === 6) return arhReadyStage;
  return a.arhReservationId && a.stage === "NEW" ? arhHoldStage : appointmentStage(a.stage);
}
export async function listScheduleAppointments(companyId: string, from: Date, to: Date, f: { workplaceId?: string; stage?: AppointmentStage | "ARH_HELD" | "ARH_READY" } = {}) {
  const rows = await prisma.appointment.findMany({
    where: { companyId, startAt: { lt: to }, endAt: { gt: from },
      ...(f.workplaceId ? { workplaceId: f.workplaceId } : {}),
    },
    include: { workplace: true, client: true, vehicle: true, master: true,
      order: { select: { id: true, number: true, numberPrefix: true, status: true } },
      arhReservationSegment: { include: { reservation: { select: { id: true, detailsSnapshot: true, production: { select: { stage: true, snapshot: true, order: { select: { id: true, number: true, numberPrefix: true, status: true } } } } } } } } },
    orderBy: { startAt: "asc" },
  });
  return groupArhIntervals(rows.map(a => {
    const link = a.arhReservationSegment;
    const details = parseReservationDetails(link?.reservation.detailsSnapshot);
    const production = link?.reservation.production;
    const snapshot = productionSnapshot.safeParse(production?.snapshot);
    return { ...a, stage: production ? productionDisplayStage(production.stage) : a.stage, productionStage: production?.stage ?? null, order: production?.order ?? a.order, arhReservationId: link?.reservationId ?? null, ordinal: link?.ordinal ?? null,
      arhClient: link ? ARH_CLIENT : null, arhVehicle: details ? [details.vehicle.make, details.vehicle.model, details.vehicle.plate].filter(Boolean).join(" ") : null,
      reason: link ? details?.requestNumber ?? null : a.reason,
      amount: link ? link.ordinal === 0 ? (snapshot.success ? snapshot.data.amount : details?.amount ?? 0) : 0 : a.amount,
    };
  }).filter(a => !f.stage || (f.stage === "ARH_HELD" ? !!a.arhReservationId && a.stage === "NEW" : f.stage === "ARH_READY" ? a.productionStage === 6 : a.stage === f.stage && a.productionStage !== 6 && (f.stage !== "NEW" || !a.arhReservationId))));
}
export async function getArhAppointmentView(companyId: string, appointmentId: string) {
  const link = await prisma.arhReservationSegment.findFirst({
    where: { companyId, appointmentId }, include: { reservation: { include: {
      segments: { orderBy: { ordinal: "asc" }, include: { appointment: { include: { workplace: true } } } },
      production: { include: { order: { select: { id: true, number: true, numberPrefix: true } } } },
    } } },
  });
  if (!link) return null;
  const details = parseReservationDetails(link.reservation.detailsSnapshot);
  const production = link.reservation.production;
  return { details, state: link.reservation.state, production: production ? { ...production, snapshot: productionSnapshot.parse(production.snapshot), localData: localProductionInput.parse(production.localData) } : null, operations: link.reservation.segments.map(segment => ({
    ...segment.appointment, operationId: segment.operationId,
    work: details?.works.find(w => w.operationId === segment.operationId),
  })) };
}

/** Загрузка поста за день, % от рабочего времени СТО. Отказы не считаются. */
export function workplaceLoad(
  appointments: { workplaceId: string; startAt: Date; endAt: Date; stage: AppointmentStage }[],
  workplaceId: string,
  day: { start: Date; end: Date },
  workMinutes: number,
): number {
  if (workMinutes <= 0) return 0;
  const busy = appointments
    .filter((a) => a.workplaceId === workplaceId && a.stage !== "CANCELLED")
    .reduce((sum, a) => {
      const s = Math.max(a.startAt.getTime(), day.start.getTime());
      const e = Math.min(a.endAt.getTime(), day.end.getTime());
      return sum + Math.max(0, e - s) / 60_000;
    }, 0);
  return Math.round((busy / workMinutes) * 100);
}

/** Загрузка всех постов за день: среднее по постам, %. */
export function dayLoad(
  appointments: { workplaceId: string; startAt: Date; endAt: Date; stage: AppointmentStage }[],
  workplaceIds: string[],
  day: { start: Date; end: Date },
  workMinutes: number,
): number {
  if (workplaceIds.length === 0) return 0;
  const sum = workplaceIds.reduce((s, id) => s + workplaceLoad(appointments, id, day, workMinutes), 0);
  return Math.round(sum / workplaceIds.length);
}

/**
 * Заказ-наряд из записи. Если клиента ещё нет в базе, он создаётся из имени и телефона записи.
 * Запись получает этап «В работе» и ссылку на заказ-наряд.
 */
export async function createOrderFromAppointment(companyId: string, id: string) {
  const a = await ownAppointment(prisma, companyId, id);
  await assertLocalAppointment(prisma, companyId, id);
  if (a.orderId) return prisma.workOrder.findUniqueOrThrow({ where: { id: a.orderId } });
  if (a.stage === "CANCELLED") throw new UserError("По отменённой записи заказ-наряд не создаётся");
  let clientId = a.clientId;
  if (!clientId) {
    const c = await createWithCode(companyId, { name: a.contactName || a.contactPhone || "Клиент из записи", phone: a.contactPhone });
    if (a.contactName || a.contactPhone)
      await prisma.clientContact.create({
        data: { clientId: c.id, code: contactCode(c.code!, 1), lastName: a.contactName, phone: a.contactPhone },
      });
    clientId = c.id;
    await prisma.appointment.update({ where: { id }, data: { clientId } });
  }
  const order = await createOrder(companyId, {
    clientId,
    vehicleId: a.vehicleId ?? undefined,
    managerId: a.masterId ?? undefined,
    reason: a.reason ?? undefined,
  });
  await prisma.appointment.update({ where: { id }, data: { orderId: order.id, stage: "IN_WORK" } });
  return order;
}

export { localMinutes };
