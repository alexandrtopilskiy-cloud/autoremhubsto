"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { EmployeeKind, LineKind } from "@prisma/client";
import { requireSession, type SessionCtx } from "@/lib/auth";
import { fields, num, rub, run, type FormState } from "@/lib/actions";
import { guarded } from "@/lib/guard";
import { prisma } from "@/lib/db";
import { OFFLINE_READ_ONLY_MESSAGE, UserError } from "@/lib/errors";
import { createProduct, createWork, createWorkGroup, resolveProductId } from "@/lib/services/catalog";
import { assertCan, assertFlag, can, checkDiscount, type Level, type Section } from "@/lib/permissions";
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
import { addVehicle } from "@/lib/services/clients";
import { addDamage, removeDamage, saveInspection, updateDamage } from "@/lib/services/inspections";
import { changeOrderLines, type OrderLineOperation } from "@/lib/services/order-line-bulk";

function bookingChanges(fd: FormData) {
  const starts = fd.getAll("bookingStart");
  const ends = fd.getAll("bookingEnd");
  const workplaces = fd.getAll("workplaceId");
  return fd.getAll("appointmentId").map((id, index) => ({
    appointmentId: String(id) || undefined,
    bookingStart: String(starts[index] ?? ""),
    bookingEnd: String(ends[index] ?? ""),
    workplaceId: String(workplaces[index] ?? ""),
  }));
}

export async function addOrderVehicleAction(clientId: string, fd: FormData) {
  const session = await requireSession();
  let vehicle: Awaited<ReturnType<typeof addVehicle>> | undefined;
  const state = await run(async () => {
    if (session.cloudReadOnly) throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
    assertCan(session.perms, "clients", "EDIT");
    if (!can(session.perms, "orders", "CREATE")) assertCan(session.perms, "orders", "EDIT");
    vehicle = await addVehicle(session.companyId, clientId, fields(fd));
  });
  if (!vehicle) return { state };
  revalidatePath(`/app/clients/${clientId}`);
  const { id, make, model, year, vin, plate } = vehicle;
  return { state, vehicle: { id, make, model, year, vin, plate } };
}

export async function createOrderAction(_: FormState, fd: FormData): Promise<FormState> {
  const s = await requireSession();
  let id: string | undefined;
  const res = await run(async () => {
    if (s.cloudReadOnly) throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
    assertCan(s.perms, "orders", "CREATE");
    const data = fields(fd);
    if (!data.clientId) throw new UserError("Выберите клиента");
    if (!data.vehicleId) throw new UserError("Выберите автомобиль");
    const bookings = bookingChanges(fd);
    if (bookings.length) assertCan(s.perms, "schedule", "CREATE");
    id = (await createOrder(s.companyId, data, bookings, true)).id;
  });
  if (!id) return res;
  revalidatePath("/app/orders");
  revalidatePath("/app/schedule");
  const destination = fd.get("afterSave") === "close" ? "/app/orders" : `/app/orders/${id}`;
  redirect(`${destination}?created=1`);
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
  const bookings = bookingChanges(fd);
  const res = await onOrder(orderId, (companyId, session) => {
    for (const { appointmentId } of bookings) assertCan(session.perms, "schedule", appointmentId ? "EDIT" : "CREATE");
    return updateOrderHeader(companyId, orderId, fields(fd), bookings);
  });
  if (res?.ok) {
    revalidatePath("/app/orders");
    revalidatePath("/app/schedule");
    for (const { appointmentId } of bookings) {
      if (appointmentId) revalidatePath(`/app/schedule/${appointmentId}`);
    }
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

export async function diagnosticCloseWarning(id:string):Promise<string|null>{
 const {requireSession}=await import("@/lib/auth");
 const {can}=await import("@/lib/permissions");
 const {isLocalRuntime}=await import("@/lib/local-runtime");
 const {prisma}=await import("@/lib/db");
 const s=await requireSession();
 if(isLocalRuntime()||s.cloudReadOnly||!can(s.perms,"orders","FULL"))return null;
 try{
  const mailbox=await prisma.diagnosticMailbox.findFirst({where:{companyId:s.companyId,enabled:true,sources:{some:{enabled:true}}},select:{id:true}});
  if(!mailbox)return null;
  const order=await prisma.workOrder.findFirst({where:{id,companyId:s.companyId},select:{vehicleId:true,acceptedAt:true,status:true}});
  if(!order||order.status==="POSTED")return null;
  const report=order.vehicleId?await prisma.vehicleDocument.findFirst({where:{companyId:s.companyId,vehicleId:order.vehicleId,source:{not:"TECHNOVECTOR"},performedAt:{gte:order.acceptedAt,lte:new Date()},OR:[{workOrderId:id},{workOrderId:null}]},select:{id:true}}):null;
  return report?null:"Для текущего заказ-наряда нет подтверждённого нового отчёта диагностики. Продолжить проведение без отчёта?";
 }catch{return "Не удалось проверить наличие нового отчёта диагностики. Продолжить проведение?";}
}

export async function addAlignmentReminderWork(orderId:string,_:FormState,fd:FormData){
 return onOrder(orderId,async(companyId,s)=>{
  const {isLocalRuntime}=await import("@/lib/local-runtime");
  const {isAlignmentOverdue}=await import("@/lib/services/alignment-reminder");
  if(isLocalRuntime())throw new UserError("Недоступно в автономном режиме");
  const requestedId = String(fd.get("refId") ?? "");
  await prisma.$transaction(async tx=>{
   await lockEditableOrder(tx,companyId,orderId);
   const order=await tx.workOrder.findFirst({where:{id:orderId,companyId},select:{vehicleId:true}});
   if(!order?.vehicleId)throw new UserError("Автомобиль не выбран");
   const settings = await tx.company.findUnique({
     where: { id: companyId }, select: { alignmentReminderWorkId: true },
   });
   const refId = settings?.alignmentReminderWorkId;
   if (!refId || refId !== requestedId) throw new UserError("Настройка услуги изменилась. Обновите страницу.");
   const work = await tx.work.findFirst({ where: { id: refId, companyId }, select: { id: true } });
   if (!work) throw new UserError("Настроенная работа удалена из справочника");
   const last=await tx.vehicleDocument.findFirst({where:{companyId,vehicleId:order.vehicleId,source:"TECHNOVECTOR",performedAt:{lte:new Date()},rawData:{path:["adjustmentConfirmed"],equals:true}},orderBy:{performedAt:"desc"},select:{performedAt:true}});
   if(!last?.performedAt||!isAlignmentOverdue(last.performedAt,new Date()))throw new UserError("Напоминание больше не актуально");
   const existing=await tx.workOrderWork.findFirst({where:{orderId,workId:refId},select:{id:true}});
   if(existing)throw new UserError("Эта работа уже добавлена");
   await addWorkFromCatalog(companyId,orderId,{refId,discount:s.perms.flags.discounts?undefined:0},tx);
  });
 });
}

export async function confirmAlignmentAdjustment(orderId: string, _: FormState, fd: FormData) {
  return onOrder(orderId, async (companyId, session) => {
    const { isLocalRuntime } = await import("@/lib/local-runtime");
    if (isLocalRuntime() || session.cloudReadOnly) throw new UserError("Недоступно в автономном режиме");
    const id = String(fd.get("documentId") ?? "");
    const revoke = fd.get("operation") === "revoke";
    if (fd.get("confirmed") !== "on") throw new UserError(revoke ? "Подтвердите отмену" : "Подтвердите выполнение регулировки");
    await prisma.$transaction(async (tx) => {
      const order = await tx.workOrder.findFirst({
        where: { id: orderId, companyId }, select: { vehicleId: true },
      });
      if (!order?.vehicleId) throw new UserError("Автомобиль не выбран");
      const doc = await tx.vehicleDocument.findFirst({
        where: {
          id, companyId, vehicleId: order.vehicleId, source: "TECHNOVECTOR",
          parseStatus: "PARTIAL", performedAt: { lte: new Date() },
        },
        select: { rawData: true },
      });
      const data = doc?.rawData;
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          !Array.isArray(data.measurements) || !data.measurements.length) {
        throw new UserError("Отчёт не готов к подтверждению");
      }
      await tx.vehicleDocument.updateMany({
        where: { id, companyId, vehicleId: order.vehicleId, parseStatus: "PARTIAL" },
        data: { rawData: revoke
          ? { ...data, adjustmentConfirmed: false, adjustmentRevokedAt: new Date().toISOString(), adjustmentRevokedBy: session.userId }
          : { ...data, adjustmentConfirmed: true, adjustmentConfirmedAt: new Date().toISOString(), adjustmentConfirmedBy: session.userId } },
      });
    }, { isolationLevel: "Serializable" });
  });
}
