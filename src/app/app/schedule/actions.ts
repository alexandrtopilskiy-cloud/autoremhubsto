"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AppointmentStage } from "@prisma/client";
import { requireSession } from "@/lib/auth";
import { fields, run, type FormState } from "@/lib/actions";
import { parseRub } from "@/lib/money";
import {
  bookExistingOrder,
  createAppointment,
  createOrderFromAppointment,
  createWorkplace,
  rescheduleAppointment,
  setAppointmentStage,
  updateAppointment,
  updateWorkplace,
} from "@/lib/services/appointments";
import { saveArhProductionLocal } from "@/lib/services/arh-production";
import { guarded } from "@/lib/guard";
import { assertCan, can } from "@/lib/permissions";
import { readBookingFields } from "@/lib/services/order-booking";
import { UserError } from "@/lib/errors";
import { findBookableOrders } from "@/lib/services/lists";
import { formatDate, orderNo } from "@/lib/format";
import { ORDER_PROGRESS, orderProgress } from "@/lib/order-progress";

const input = (fd: FormData) => ({ ...fields(fd), amount: parseRub(fd.get("amount")?.toString()) ?? 0 });

export async function createAppointmentAction(_: FormState, fd: FormData): Promise<FormState> {
  const s = await requireSession();
  let date: string | undefined;
  const res = await run(async () => {
    assertCan(s.perms, "schedule", "CREATE");
    await createAppointment(s.companyId, input(fd));
    date = fields(fd).date;
  });
  if (!date) return res;
  revalidatePath("/app/schedule");
  redirect(`/app/schedule?date=${date}`);
}

export async function updateAppointmentAction(id: string, _: FormState, fd: FormData) {
  const result = await guarded("schedule", "EDIT", `/app/schedule/${id}`, (c) => updateAppointment(c, id, input(fd)));
  if (result?.ok) revalidatePath("/app/orders");
  return result;
}

export async function setAppointmentStageAction(id: string, stage: AppointmentStage) {
  const result = await guarded("schedule", "EDIT", `/app/schedule/${id}`, (c) => setAppointmentStage(c, id, stage));
  if (result?.ok) revalidatePath("/app/orders");
  return result;
}

export async function createOrderFromAppointmentAction(id: string): Promise<FormState> {
  const s = await requireSession();
  let orderId: string | undefined;
  const res = await run(async () => {
    assertCan(s.perms, "orders", "CREATE");
    orderId = (await createOrderFromAppointment(s.companyId, id)).id;
  });
  if (!orderId) return res;
  redirect(`/app/orders/${orderId}`);
}

export async function createWorkplaceAction(_: FormState, fd: FormData) {
  return guarded("settings", "EDIT", "/app/settings", (c) => createWorkplace(c, fields(fd)));
}

export async function updateWorkplaceAction(id: string, _: FormState, fd: FormData) {
  return guarded("settings", "EDIT", "/app/settings", (c) => updateWorkplace(c, id, fields(fd)));
}

export async function bookExistingOrderAction(_: FormState, fd: FormData) {
  const data = fields(fd);
  const res = await guarded("schedule", "CREATE", "/app/schedule", async (companyId, session) => {
    assertCan(session.perms, "orders", "EDIT");
    const booking = readBookingFields(data);
    if (!data.orderId || !data.clientId || !data.vehicleId || !booking) throw new UserError("Выберите заказ-наряд и укажите время записи");
    await bookExistingOrder(companyId, data.orderId, booking, { clientId: data.clientId, vehicleId: data.vehicleId }, true);
  });
  if (res?.ok) {
    revalidatePath("/app/orders");
    revalidatePath(`/app/orders/${data.orderId}`);
    redirect(`/app/schedule?date=${data.bookingStart.slice(0, 10)}`);
  }
  return res;
}


export async function bookingOrdersAction(clientId: string, vehicleId: string) {
  const session = await requireSession();
  let orders: { id: string; label: string; bookingCount: number }[] = [];
  const result = await run(async () => {
    assertCan(session.perms, "schedule", "CREATE");
    assertCan(session.perms, "orders", "EDIT");
    const now = new Date();
    orders = (await findBookableOrders(session.companyId, clientId, vehicleId)).map((order) => {
      const status = orderProgress(order, now);
      return {
        id: order.id, bookingCount: order.appointments.filter(({ stage }) => stage !== "CANCELLED").length,
        label: [orderNo(order.number, order.numberPrefix, session.documentFormat), formatDate(order.acceptedAt), ORDER_PROGRESS[status], order.reason].filter(Boolean).join(" · "),
      };
    });
  });
  return { orders, error: result?.error };
}

export async function rescheduleAppointmentAction(id: string, input: unknown, copy = false) {
  const result = await guarded("schedule", "EDIT", "/app/schedule", (companyId, session) => {
    if (copy) assertCan(session.perms, "schedule", "CREATE");
    return rescheduleAppointment(companyId, id, input, can(session.perms, "orders", "EDIT"), copy === true);
  });
  if (result?.ok) {
    revalidatePath("/app/orders");
    revalidatePath("/app/orders/[id]", "page");
    revalidatePath("/app/schedule/[id]", "page");
  }
  return result;
}

export async function saveArhProductionAction(id: string, revision: number, localRevision: number, _: FormState, fd: FormData) {
  return guarded("schedule", "EDIT", `/app/schedule/${id}`, async companyId => {
    const works = [...fd.keys()].filter(k => k.startsWith("executor:")).map(k => {
      const operationId = k.slice(9);
      const time = String(fd.get("minutes:" + operationId) ?? "").trim();
      return { operationId, executorId: String(fd.get(k) ?? "") || null, actualMinutes: time === "" ? null : Number(time) };
    });
    const parts = [...fd.keys()].filter(k => k.startsWith("product:") && fd.get(k)).map(k => ({
      lineId:k.slice(8), productId:String(fd.get(k)),
    }));
    await saveArhProductionLocal(companyId,id,revision,localRevision,{ managerId:String(fd.get("managerId") ?? "") || null, works, parts });
  });
}
