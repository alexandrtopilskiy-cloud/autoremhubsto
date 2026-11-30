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
  appointment: { startAt: Date; endAt: Date; stage: AppointmentStage } | null;
};

const overdueBefore = (now: Date) => new Date(now.valueOf() - 60 * 60_000);

export function orderProgress(order: OrderProgressSource, now = new Date()): Progress {
  if (order.status === "POSTED") return "DONE";
  const booking = order.appointment;
  if (!booking || booking.stage === "CANCELLED") return "CREATED";
  if (booking.startAt > now) return "BOOKED";
  return booking.endAt < overdueBefore(now) ? "OVERDUE" : "ACTIVE";
}

export function orderProgressWhere(progress: string | undefined, now: Date): Prisma.WorkOrderWhereInput {
  const booking = { stage: { not: "CANCELLED" as const } };
  const before = overdueBefore(now);
  switch (progress) {
    case "CREATED": return { status: "DRAFT", appointment: { isNot: booking } };
    case "BOOKED": return { status: "DRAFT", appointment: { is: { ...booking, startAt: { gt: now } } } };
    case "ACTIVE": return { status: "DRAFT", appointment: { is: { ...booking, startAt: { lte: now }, endAt: { gte: before } } } };
    case "OVERDUE": return { status: "DRAFT", appointment: { is: { ...booking, startAt: { lte: now }, endAt: { lt: before } } } };
    case "DONE": return { status: "POSTED" };
    default: return {};
  }
}
