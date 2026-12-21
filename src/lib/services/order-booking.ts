import type { Prisma, WorkOrder } from "@prisma/client";
import { ARH_MANAGED_APPOINTMENT, NotFoundError, UserError } from "../errors";
import { addDays, isDateStr, isTimeStr, localDate, localToUtc, minutesToTime } from "../time";

type Tx = Prisma.TransactionClient;
export type BookingFields = { bookingStart?: string; bookingEnd?: string; workplaceId?: string };
export type OrderBookingChange = BookingFields & { appointmentId?: string };

export function readBookingFields(input: Record<string, string>): BookingFields | undefined {
  if (!("bookingStart" in input || "bookingEnd" in input || "workplaceId" in input)) return;
  return { bookingStart: input.bookingStart, bookingEnd: input.bookingEnd, workplaceId: input.workplaceId };
}

function localDateTime(value: string, offset: number, allowMidnight = false) {
  const [date, time, extra] = value.split("T");
  const midnight = allowMidnight && time === "24:00";
  if (extra !== undefined || !isDateStr(date) || (!midnight && !isTimeStr(time))) throw new UserError("Проверьте дату и время записи");
  const utc = localToUtc(date, midnight ? "00:00" : time, offset);
  if (localDate(utc, offset) !== date) throw new UserError("Проверьте дату и время записи");
  return midnight ? localToUtc(addDays(date, 1), "00:00", offset) : utc;
}

/** Check the durable link, never the displayed label or stage. */
export async function assertLocalAppointment(tx: Tx, companyId: string, appointmentId: string) {
  if (await tx.arhReservationSegment.findFirst({ where: { companyId, appointmentId }, select: { appointmentId: true } })) {
    throw new UserError(ARH_MANAGED_APPOINTMENT);
  }
}

/** Serialize availability checks and writes in the same transaction. */
export async function lockSchedule(tx: Tx, companyId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyId}, 61123))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId}, 61124))`;
}

export async function checkBookingSlot(
  tx: Tx, companyId: string, workplaceId: string, startAt: Date, endAt: Date, existingId?: string, pendingIds: string[] = [],
) {
  if (!(endAt > startAt)) throw new UserError("Окончание записи должно быть позже начала");
  const workplace = await tx.workplace.findFirst({ where: { id: workplaceId, companyId } });
  if (!workplace) throw new NotFoundError("Пост");
  const excludedIds = existingId ? [...pendingIds, existingId] : pendingIds;
  const occupied = await tx.appointment.findFirst({
    where: { companyId, workplaceId, stage: { not: "CANCELLED" }, startAt: { lt: endAt }, endAt: { gt: startAt },
      ...(excludedIds.length ? { id: { notIn: excludedIds } } : {}) },
    select: { id: true },
  });
  if (occupied) throw new UserError(`На посту «${workplace.name}» это время уже занято`);
}

export async function saveOrderBooking(
  tx: Tx, order: Pick<WorkOrder, "id" | "companyId" | "clientId" | "vehicleId" | "reason">,
  booking: BookingFields, { appointmentId, checkWorkday = false, pendingIds = [] }: {
    appointmentId?: string; checkWorkday?: boolean; pendingIds?: string[];
  } = {},
) {
  const { id: orderId, companyId, clientId, vehicleId } = order;
  await lockSchedule(tx, companyId);
  if (appointmentId) await assertLocalAppointment(tx, companyId, appointmentId);
  const existing = appointmentId
    ? await tx.appointment.findFirst({ where: { id: appointmentId, companyId, orderId, stage: { not: "CANCELLED" } } })
    : null;
  if (appointmentId && !existing) throw new NotFoundError("Запись");

  const { workplaceId, bookingStart, bookingEnd } = booking;
  if (existing && !workplaceId && !bookingStart && !bookingEnd) {
    return tx.appointment.update({ where: { id: existing.id }, data: { stage: "CANCELLED" } });
  }
  if (!workplaceId || !bookingStart || !bookingEnd) throw new UserError("Укажите начало, окончание записи и пост");
  if (!vehicleId) throw new UserError("Выберите автомобиль для записи");

  const { utcOffset, dayStart, dayEnd } = await tx.company.findUniqueOrThrow({
    where: { id: companyId }, select: { utcOffset: true, dayStart: true, dayEnd: true },
  });
  const startAt = localDateTime(bookingStart, utcOffset);
  const endAt = localDateTime(bookingEnd, utcOffset, checkWorkday);
  if (checkWorkday) {
    for (const [value, isStart] of [[bookingStart, true], [bookingEnd, false]] as const) {
      const [hour, minute] = value.split("T")[1].split(":").map(Number);
      if (minute % 15 !== 0) throw new UserError("Время записи должно быть кратно 15 минутам");
      const minutes = hour * 60 + minute;
      if (minutes < dayStart || minutes > dayEnd || (isStart && minutes === dayEnd)) {
        throw new UserError(`Выберите время записи в пределах рабочего дня: ${minutesToTime(dayStart)}–${minutesToTime(dayEnd)}`);
      }
    }
  }
  await checkBookingSlot(tx, companyId, workplaceId, startAt, endAt, existing?.id, pendingIds);
  const data = { workplaceId, startAt, endAt, clientId, vehicleId };
  if (existing) return tx.appointment.update({ where: { id: existing.id }, data });
  return tx.appointment.create({ data: { ...data, companyId, orderId, reason: order.reason } });
}

export function slotBooking(params: { workplaceId?: string; date?: string; start?: string; end?: string; endDate?: string }) {
  const { workplaceId, date, start, end, endDate } = params;
  if (!workplaceId || !isDateStr(date) || !isTimeStr(start) || !isTimeStr(end)) return;
  return { workplaceId, start: `${date}T${start}`, end: `${isDateStr(endDate) ? endDate : date}T${end}` };
}
