"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { EmployeeKind, LineKind } from "@prisma/client";
import { requireSession, type SessionCtx } from "@/lib/auth";
import { fields, num, rub, run, type FormState } from "@/lib/actions";
import { guarded } from "@/lib/guard";
import { prisma } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { createProduct, createWork, createWorkGroup, resolveProductId } from "@/lib/services/catalog";
import { assertCan, assertFlag, checkDiscount, type Level, type Section } from "@/lib/permissions";
import {
  addItem,
  addItemFromCatalog,
  addWorkFromCatalog,
  addPayment,
  addWork,
  assignOrderLineEmployee,
  createOrder,
  lockEditableOrder,
  postOrder,
  removeItem,
  removeWork,
  unpostOrder,
  updateOrderHeader,
  updateWorkLine,
  updateItemLine,
} from "@/lib/services/orders";
import { cancelRequest, issueRequest, removeRequestLine, requestPart } from "@/lib/services/parts-requests";
import { addDamage, removeDamage, saveInspection, updateDamage } from "@/lib/services/inspections";
import { changeOrderLines, type OrderLineOperation } from "@/lib/services/order-line-bulk";
import { bookExistingOrder, updateOrderAppointment } from "@/lib/services/appointments";
import { readBookingFields } from "@/lib/services/order-booking";

export async function createOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  const s = await requireSession();
  let id: string | undefined;
  const res = await run(async () => {
    assertCan(s.perms, "orders", "CREATE");
    const data = fields(fd);
    if (!data.clientId) throw new UserError("Выберите клиента");
    if (!data.vehicleId) throw new UserError("Выберите автомобиль");
    const starts = fd.getAll("bookingStart");
    const ends = fd.getAll("bookingEnd");
    const workplaces = fd.getAll("workplaceId");
    const bookings = starts.map((value, index) => ({
      bookingStart: String(value), bookingEnd: String(ends[index] ?? ""), workplaceId: String(workplaces[index] ?? ""),
    })).filter(({ bookingStart, bookingEnd, workplaceId }) => bookingStart || bookingEnd || workplaceId);
    if (bookings.length) assertCan(s.perms, "schedule", "CREATE");
    id = (await createOrder(s.companyId, data, bookings)).id;
  });
  if (!id) return res;
  revalidatePath("/app/schedule");
  redirect(`/app/orders/${id}`);
}

/** Действие над заказ-нарядом: по умолчанию нужна правка заказ-нарядов. */
async function onOrder(
  orderId: string,
  fn: (companyId: string, s: SessionCtx) => Promise<unknown>,
  level: Level = "EDIT",
  section: Section = "orders",
): Promise<FormState> {
  return guarded(section, level, `/app/orders/${orderId}`, fn);
}

export async function updateHeaderAction(orderId: string, _: FormState, fd: FormData) {
  const res = await onOrder(orderId, (c) => updateOrderHeader(c, orderId, fields(fd)));
  if (res?.ok) revalidatePath("/app/schedule");
  return res;
}

export async function saveOrderAppointmentAction(orderId: string, appointmentId: string | null, _: FormState, fd: FormData) {
  const res = await onOrder(orderId, async (companyId, session) => {
    assertCan(session.perms, "schedule", appointmentId ? "EDIT" : "CREATE");
    const booking = readBookingFields(fields(fd));
    if (!booking) throw new UserError("Укажите начало, окончание записи и пост");
    if (appointmentId) return updateOrderAppointment(companyId, orderId, appointmentId, booking);
    return bookExistingOrder(companyId, orderId, booking);
  });
  if (res?.ok) {
    revalidatePath("/app/orders");
    revalidatePath("/app/schedule");
    if (appointmentId) revalidatePath(`/app/schedule/${appointmentId}`);
  }
  return res;
}

export async function addWorkAction(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, (c, s) => {
    assertFlag(s.perms, "prices");
    checkDiscount(s.perms, fd.get("discount"));
    return addWork(c, orderId, { ...fields(fd), normHours: num(fd, "normHours"), price: rub(fd, "price", "Цена") });
  });
}

export async function addItemAction(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, (c, s) => {
    assertFlag(s.perms, "prices");
    checkDiscount(s.perms, fd.get("discount"));
    return addItem(c, orderId, { ...fields(fd), qty: num(fd, "qty"), price: rub(fd, "price", "Цена") });
  });
}

export async function addPaymentAction(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, (c) => {
    const amount = rub(fd, "amount");
    const refund = fd.get("refund") === "1";
    return addPayment(c, orderId, {
      amount: refund ? -Math.abs(amount) : amount,
      method: fields(fd).method as "CASH",
      cashboxId: fields(fd).cashboxId,
      comment: fields(fd).comment,
    });
  }, "CREATE", "cash");
}

export async function removeWorkAction(orderId: string, lineId: string) {
  return onOrder(orderId, (c) => removeWork(c, orderId, lineId));
}

export async function removeItemAction(orderId: string, lineId: string) {
  return onOrder(orderId, (c) => removeItem(c, orderId, lineId));
}


export async function postAction(orderId: string) {
  return onOrder(orderId, (c) => postOrder(c, orderId), "FULL");
}

export async function unpostAction(orderId: string) {
  return onOrder(orderId, (c) => unpostOrder(c, orderId), "FULL");
}

export async function addWorkFromCatalogAction(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, (c, s) => {
    checkDiscount(s.perms, fd.get("discount"));
    return addWorkFromCatalog(c, orderId, { ...fields(fd), qty: num(fd, "qty") });
  });
}

export async function addItemFromCatalogAction(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, async (c, s) => {
    checkDiscount(s.perms, fd.get("discount"));
    const f = fields(fd);
    return addItemFromCatalog(c, orderId, { ...f, refId: await resolveProductId(c, { productId: f.refId, barcode: f.barcode }), qty: num(fd, "qty") });
  });
}

export async function attachCatalogLineAction(orderId: string, kind: LineKind, refId: string) {
  return onOrder(orderId, (companyId, s) => {
    const data = { refId, discount: s.perms.flags.discounts ? undefined : 0 };
    if (kind === "WORK") return addWorkFromCatalog(companyId, orderId, data);
    if (kind === "ITEM") return addItemFromCatalog(companyId, orderId, data);
    throw new UserError("Неизвестный вид строки");
  });
}

export async function createCatalogLineAction(orderId: string, kind: LineKind, fd: FormData) {
  return onOrder(orderId, async (companyId, s) => {
    assertCan(s.perms, "catalog", "CREATE");
    if (fd.get("price")) assertFlag(s.perms, "prices");
    const data = { ...fields(fd), price: fd.get("price") ? rub(fd, "price", "Цена") : 0 };
    const discount = s.perms.flags.discounts ? undefined : 0;
    await prisma.$transaction(async (tx) => {
      await lockEditableOrder(tx, companyId, orderId);
      if (kind === "WORK") {
        const existingGroup = fields(fd).groupId;
        const groupName = fields(fd).workGroupName;
        const groupId = existingGroup || (groupName ? (await createWorkGroup(companyId, groupName, tx)).id : undefined);
        const work = await createWork(companyId, { ...data, groupId, normHours: num(fd, "normHours") }, tx);
        await addWorkFromCatalog(companyId, orderId, { refId: work.id, discount }, tx);
      } else if (kind === "ITEM") {
        const product = await createProduct(companyId, { ...data, minQty: num(fd, "minQty") }, tx);
        await addItemFromCatalog(companyId, orderId, { refId: product.id, discount }, tx);
      } else {
        throw new UserError("Неизвестный вид строки");
      }
    });
  });
}

export async function assignOrderLineEmployeeAction(orderId: string, kind: LineKind, lineId: string, role: EmployeeKind, employeeId: string) {
  return onOrder(orderId, (companyId) => assignOrderLineEmployee(companyId, orderId, lineId, { kind, role, employeeId }));
}

export async function saveOrderLineAction(orderId: string, kind: LineKind, lineId: string, fd: FormData) {
  return onOrder(orderId, (companyId, s) => {
    if (fd.has("price")) assertFlag(s.perms, "prices");
    if (fd.has("discount")) assertFlag(s.perms, "discounts");
    const data = fields(fd);
    const pricing = { price: fd.has("price") ? rub(fd, "price", "Цена") : undefined, discount: num(fd, "discount"), managerId: data.managerId };
    if (kind === "WORK") {
      return updateWorkLine(companyId, orderId, lineId, {
        ...pricing, unitNormHours: num(fd, "unitNormHours"), multiplicity: num(fd, "multiplicity"), executorId: data.executorId,
      });
    }
    if (kind === "ITEM") return updateItemLine(companyId, orderId, lineId, { ...pricing, qty: num(fd, "qty"), note: data.note });
    throw new UserError("Неизвестный вид строки");
  });
}

export async function changeOrderLinesAction(orderId: string, kind: LineKind, operation: OrderLineOperation, lineIds: string[]) {
  const result = await onOrder(orderId, (companyId) => changeOrderLines(companyId, orderId, kind, operation, lineIds));
  if (result?.ok && operation === "RECOMMEND") {
    revalidatePath("/app/recommendations");
    revalidatePath("/app/recommendations/[id]", "page");
    revalidatePath("/app/orders/[id]", "page");
  }
  return result;
}

export async function lineToRecommendationAction(orderId: string, kind: LineKind, lineId: string) {
  return changeOrderLinesAction(orderId, kind, "RECOMMEND", [lineId]);
}

// --- требования на запчасти ---

export async function requestPartAction(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, (c, s) => requestPart(c, orderId, s.userId, { ...fields(fd), qty: num(fd, "qty") }));
}

export async function removeRequestLineAction(orderId: string, requestId: string, lineId: string) {
  return onOrder(orderId, (c) => removeRequestLine(c, requestId, lineId));
}

export async function issueRequestAction(orderId: string, requestId: string) {
  return onOrder(orderId, (c) => issueRequest(c, requestId), "EDIT", "stock");
}

export async function cancelRequestAction(orderId: string, requestId: string) {
  return onOrder(orderId, (c) => cancelRequest(c, requestId), "EDIT", "stock");
}

// --- акт осмотра ---

export async function saveInspectionAction(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, (c) =>
    saveInspection(c, orderId, {
      fuel: fields(fd).fuel,
      items: fd.getAll("items").map(String),
      dirty: fd.get("dirty") === "on",
      dark: fd.get("dark") === "on",
      notes: fields(fd).notes,
    }),
  );
}

export type DamageInput = { zone?: string; type?: string; size?: number | null; note?: string | null; x?: number; y?: number };

/** Отметка на развёртке: деталь и точка, куда ткнули, вид и размер повреждения. */
export async function addDamageAction(orderId: string, input: DamageInput) {
  return onOrder(orderId, (c) => addDamage(c, orderId, input));
}

export async function updateDamageAction(orderId: string, index: number, input: DamageInput) {
  return onOrder(orderId, (c) => updateDamage(c, orderId, index, input));
}

export async function removeDamageAction(orderId: string, index: number) {
  return onOrder(orderId, (c) => removeDamage(c, orderId, index));
}
