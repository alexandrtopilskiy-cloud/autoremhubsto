import type { AppointmentStage, DocStatus, Prisma } from "@prisma/client";

export const ORDER_PROGRESS = {
  CREATED: "Создан",
  BOOKED: "Запись",
  ACTIVE: "В работе",
  OVERDUE: "Просрочен",
  APPROVAL: "Требует согласования",
  DONE: "Выполнен",
} as const;

type Progress = keyof typeof ORDER_PROGRESS;
type OrderProgressSource = {
  status: DocStatus;
  appointments: { startAt: Date; endAt: Date; stage: AppointmentStage }[];
};

export const BOOKING_GRACE_MS = 60 * 60_000;
const overdueBefore = (now: Date) => new Date(now.valueOf() - BOOKING_GRACE_MS);

export function orderProgress(order: OrderProgressSource, now = new Date()): Progress {
  if (order.status === "POSTED") return "DONE";
  const bookings = order.appointments.filter(({ stage }) => stage !== "CANCELLED");
  const before = overdueBefore(now);
  if (bookings.some(({ startAt, endAt }) => startAt <= now && endAt >= before)) return "ACTIVE";
  if (bookings.some(({ startAt }) => startAt > now)) return "BOOKED";
  return bookings.length ? "OVERDUE" : "CREATED";
}

export function orderProgressWhere(progress: string | undefined, now: Date): Prisma.WorkOrderWhereInput {
  const booking = { stage: { not: "CANCELLED" as const } };
  const future = { ...booking, startAt: { gt: now } };
  const active = { ...booking, startAt: { lte: now }, endAt: { gte: overdueBefore(now) } };
  switch (progress) {
    case "CREATED": return { status: "DRAFT", appointments: { none: booking } };
    case "BOOKED": return { status: "DRAFT", appointments: { some: future, none: active } };
    case "ACTIVE": return { status: "DRAFT", appointments: { some: active } };
    case "OVERDUE": return { status: "DRAFT", appointments: { some: booking, none: { OR: [active, future] } } };
    case "DONE": return { status: "POSTED" };
    default: return {};
  }
}
