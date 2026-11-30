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
  setAppointmentStage,
  updateAppointment,
  updateWorkplace,
} from "@/lib/services/appointments";
import { guarded } from "@/lib/guard";
import { assertCan } from "@/lib/permissions";
import { readBookingFields } from "@/lib/services/order-booking";
import { UserError } from "@/lib/errors";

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
    if (!data.orderId || !booking) throw new UserError("Выберите заказ-наряд и укажите время записи");
    await bookExistingOrder(companyId, data.orderId, booking);
  });
  if (res?.ok) {
    revalidatePath("/app/orders");
    redirect(`/app/schedule?date=${data.bookingStart.slice(0, 10)}`);
  }
  return res;
}
