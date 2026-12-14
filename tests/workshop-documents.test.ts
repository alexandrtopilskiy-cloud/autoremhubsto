import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { documentJournal } from "@/lib/services/documents";
import { createOrder } from "@/lib/services/orders";
import { createReceipt } from "@/lib/services/stock";
import { moveToTrash, restoreFromTrash } from "@/lib/services/trash";
import { deleteWorkshopDocuments, previewWorkshopDocuments, WORKSHOP_DOCUMENT_KINDS } from "@/lib/services/workshop-documents";

const from = "2026-12-09";
const to = from;
const within = new Date("2026-12-08T21:00:00Z");
const before = new Date("2026-12-08T20:59:59Z");
const after = new Date("2026-12-09T21:00:00Z");

async function workshop(name: string) {
  const { id } = await prisma.company.create({ data: { name } });
  const client = await prisma.client.create({ data: { companyId: id, name: "Клиент" } });
  return { id, clientId: client.id };
}

describe("удаление документов по СТО и периоду", () => {
  it("после полной очистки начинает каждый вид с 00001 только в выбранной СТО", async () => {
    const { id: companyId, clientId } = await workshop("Альфа");
    const other = await workshop("Бета");
    await createOrder(other.id, { clientId: other.clientId });
    await createOrder(companyId, { clientId });
    await createReceipt(companyId, {});
    const keys = ["workOrder", "receipt", "writeoff", "inventory", "sale", "estimate", "supplierOrder", "partsRequest"];
    await prisma.counter.createMany({ data: keys.slice(2).concat("other").map((key) => ({ companyId, key, value: 11 })) });
    const filter = { companyId, kinds: WORKSHOP_DOCUMENT_KINDS, from: "", to: "" };
    const plan = await previewWorkshopDocuments(filter);
    expect(plan).toMatchObject({ total: 2, resetNumbers: true });
    await deleteWorkshopDocuments(filter, plan.digest);
    expect(await prisma.counter.findMany({ where: { companyId } })).toEqual([{ companyId, key: "other", value: 11 }]);
    expect((await createOrder(companyId, { clientId })).number).toBe(1);
    expect((await createOrder(companyId, { clientId })).number).toBe(2);
    expect((await createReceipt(companyId, {})).number).toBe(1);
    expect((await createOrder(other.id, { clientId: other.clientId })).number).toBe(2);
    const period = { from: new Date(0), to: new Date(Date.now() + 60_000) };
    const numbers = async (id: string) => (await documentJournal(id, period)).map((row) => row.number).sort();
    expect(await numbers(companyId)).toEqual(["ЗН-00001", "ЗН-00002", "ПН-00001"]);
    expect(await numbers(other.id)).toEqual(["ЗН-1", "ЗН-2"]);
  });

  it("не сбрасывает счётчики при частичном удалении и повторно проверяет полноту отбора", async () => {
    const { id: companyId, clientId } = await workshop("Альфа");
    await createOrder(companyId, { clientId });
    const filter = { companyId, kinds: ["ORDER"], from: "", to: "" };
    const full = await previewWorkshopDocuments(filter);
    expect(full.resetNumbers).toBe(true);
    await createReceipt(companyId, {});
    await expect(deleteWorkshopDocuments(filter, full.digest)).rejects.toThrow("Список документов изменился");
    const partial = await previewWorkshopDocuments(filter);
    expect(partial.resetNumbers).toBe(false);
    await deleteWorkshopDocuments(filter, partial.digest);
    expect((await createOrder(companyId, { clientId })).number).toBe(2);
  });

  it("при восстановлении из корзины после сброса не выдаёт занятый номер повторно", async () => {
    const { id: companyId, clientId } = await workshop("Альфа");
    await createOrder(companyId, { clientId });
    const second = await createOrder(companyId, { clientId });
    const item = await moveToTrash(companyId, "ORDER", second.id);
    const filter = { companyId, kinds: ["ORDER"], from: "", to: "" };
    await deleteWorkshopDocuments(filter, (await previewWorkshopDocuments(filter)).digest);
    expect((await createOrder(companyId, { clientId })).number).toBe(1);
    await restoreFromTrash(companyId, item.id);
    expect((await createOrder(companyId, { clientId })).number).toBe(3);
  });

  it("удаляет проведённый ЗН, его строки, файлы и складское движение только у выбранной СТО", async () => {
    const target = await workshop("Альфа");
    const other = await workshop("Бета");
    const createOrder = ({ id, clientId }: typeof target, number: number, acceptedAt: Date) =>
      prisma.workOrder.create({ data: { companyId: id, clientId, number, acceptedAt, status: "POSTED" } });
    const [order, earlier, later, foreign] = await Promise.all([
      createOrder(target, 1, within), createOrder(target, 2, before), createOrder(target, 3, after), createOrder(other, 1, within),
    ]);
    const product = await prisma.product.create({ data: { companyId: target.id, name: "Фильтр" } });
    await prisma.workOrderItem.create({ data: { orderId: order.id, name: product.name, productId: product.id, qty: 1, price: 100 } });
    await prisma.stockMove.create({ data: { companyId: target.id, productId: product.id, kind: "ORDER", docId: order.id, qty: -1 } });
    await prisma.attachment.create({ data: {
      companyId: target.id, docKind: "ORDER", docId: order.id, name: "test.txt", mime: "text/plain", size: 1, data: Buffer.from("a"),
    } });
    const filter = { companyId: target.id, kinds: ["ORDER"], from, to };
    const plan = await previewWorkshopDocuments(filter);
    expect(plan).toMatchObject({ total: 1, blockers: [], resetNumbers: false });
    expect(await deleteWorkshopDocuments(filter, plan.digest)).toBe(1);
    expect(await prisma.workOrder.findMany({ select: { id: true } })).toEqual(
      expect.arrayContaining([earlier, later, foreign].map(({ id }) => ({ id }))),
    );
    expect(await prisma.workOrder.findUnique({ where: { id: order.id } })).toBeNull();
    expect(await prisma.workOrderItem.count()).toBe(0);
    expect(await prisma.stockMove.count()).toBe(0);
    expect(await prisma.attachment.count()).toBe(0);
  });

  it("блокирует каскадное удаление оплаты вне периода и обнаруживает устаревший просмотр", async () => {
    const { id: companyId, clientId } = await workshop("Альфа");
    const order = await prisma.workOrder.create({ data: { companyId, clientId, number: 1, acceptedAt: within } });
    await prisma.payment.create({ data: { companyId, orderId: order.id, paidAt: after, method: "CASH", amount: 100 } });
    const filter = { companyId, kinds: ["ORDER", "PAYMENT"], from, to };
    const blocked = await previewWorkshopDocuments(filter);
    expect(blocked.blockers[0]).toContain("Оплаты ЗН вне отбора: 1");
    await expect(deleteWorkshopDocuments(filter, blocked.digest)).rejects.toThrow("Оплаты ЗН вне отбора");
    expect(await prisma.workOrder.count()).toBe(1);
    expect(await prisma.payment.count()).toBe(1);

    const wider = { ...filter, to: "" };
    const plan = await previewWorkshopDocuments(wider);
    await prisma.workOrder.create({ data: { companyId, clientId, number: 2, acceptedAt: within } });
    await expect(deleteWorkshopDocuments(wider, plan.digest)).rejects.toThrow("Список документов изменился");
    const updated = await previewWorkshopDocuments(wider);
    expect(await deleteWorkshopDocuments(wider, updated.digest)).toBe(3);
  });

  it("удаляет приход и кассовую оплату только при явном выборе обоих видов", async () => {
    const { id: companyId } = await workshop("Альфа");
    const supplier = await prisma.supplier.create({ data: { companyId, name: "Поставщик" } });
    const order = await prisma.supplierOrder.create({ data: { companyId, supplierId: supplier.id, number: 1, status: "RECEIVED" } });
    const receipt = await prisma.receipt.create({ data: { companyId, number: 1, date: within, supplierOrderId: order.id, status: "POSTED" } });
    const cashbox = await prisma.cashbox.create({ data: { companyId, name: "Касса", kind: "CASH" } });
    await prisma.cashOperation.create({ data: { companyId, cashboxId: cashbox.id, receiptId: receipt.id, amount: -100, category: "Поставщики", date: within } });

    const filter = { companyId, kinds: ["RECEIPT"], from, to };
    const blocked = await previewWorkshopDocuments(filter);
    expect(blocked.blockers[0]).toContain("Связанные денежные операции вне отбора: 1");
    await expect(deleteWorkshopDocuments(filter, blocked.digest)).rejects.toThrow("денежные операции");
    const withCash = { ...filter, kinds: ["RECEIPT", "CASH"] };
    const plan = await previewWorkshopDocuments(withCash);
    expect(await deleteWorkshopDocuments(withCash, plan.digest)).toBe(2);
    expect(await prisma.supplierOrder.findUnique({ where: { id: order.id } })).toMatchObject({ status: "SENT" });
  });
});
