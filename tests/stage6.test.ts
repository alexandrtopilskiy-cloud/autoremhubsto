import { orderStaff } from "./order-staff";
import { describe, expect, it } from "vitest";
import { registerCompany } from "@/lib/services/accounts";
import { addAttachment, deleteAttachment, getAttachment, listAttachments } from "@/lib/services/attachments";
import { createProduct, createWork, deleteWork } from "@/lib/services/catalog";
import { wg } from "./work-group";
import { addVehicle, createClient } from "@/lib/services/clients";
import { documentJournal } from "@/lib/services/documents";
import {
  addEstimateLine,
  addEstimateLineFromCatalog,
  createEstimate,
  estimateToOrder,
  getEstimate,
} from "@/lib/services/estimates";
import { assignOrderLineEmployee, addItem, addItemFromCatalog, addWork, createOrder, getOrder, orderSummary, postOrder } from "@/lib/services/orders";
import { cancelRequest, issueRequest, listPartsRequests, requestPart } from "@/lib/services/parts-requests";
import {
  addRecommendationLine,
  changeRecommendationLines,
  listRecommendationDocuments,
  recommendationOrderChoices,
  transferRecommendationsToOrder,
  vehicleRecommendations,
} from "@/lib/services/recommendations";
import { createEmployee } from "@/lib/services/staff";
import { addReceiptLine, createReceipt, postReceipt, stockBalances } from "@/lib/services/stock";
import { updateCompany } from "@/lib/services/settings";
import { NotFoundError } from "@/lib/errors";
import { changeOrderLines } from "@/lib/services/order-line-bulk";

const ALL = { from: new Date(0), to: new Date(Date.now() + 86_400_000) };

async function setup() {
  const reg = await registerCompany({ companyName: "СТО Альфа", name: "Анна", email: "a@x.ru", password: "password1" });
  const a = reg.company.id;
  const b = (await registerCompany({ companyName: "СТО Бета", name: "Борис", email: "b@x.ru", password: "password2" })).company.id;
  await updateCompany(a, { name: "СТО Альфа", hourPrice: 200000 });
  const c = await createClient(a, { name: "Иванов", discount: 10 });
  const v = await addVehicle(a, c.id, { make: "Kia", model: "Rio" });
  const oil = await createProduct(a, { name: "Масло 5W-30", unit: "л", price: 90000 });
  const r = await createReceipt(a, {});
  await addReceiptLine(a, r.id, { productId: oil.id, qty: 10, cost: 50000 });
  await postReceipt(a, r.id);
  return { a, b, userId: reg.user.id, c, v, oil };
}

describe("вложения", () => {
  it("файл прикрепляется только к своему документу, лимит 10 МБ", async () => {
    const { a, b, c } = await setup();
    const o = await createOrder(a, { clientId: c.id });
    const file = { name: "фото.jpg", type: "image/jpeg", size: 3, bytes: new Uint8Array([1, 2, 3]) };
    const att = await addAttachment(a, "ORDER", o.id, file);
    await expect(addAttachment(b, "ORDER", o.id, file)).rejects.toBeInstanceOf(NotFoundError);
    await expect(addAttachment(a, "ORDER", o.id, { ...file, size: 11 * 1024 * 1024 })).rejects.toThrow("10 МБ");
    expect(await listAttachments(a, "ORDER", o.id)).toEqual([expect.objectContaining({ name: "фото.jpg", size: 3 })]);
    expect([...(await getAttachment(a, att.id)).data]).toEqual([1, 2, 3]);
    await expect(getAttachment(b, att.id)).rejects.toBeInstanceOf(NotFoundError);
    await deleteAttachment(b, att.id);
    expect(await listAttachments(a, "ORDER", o.id)).toHaveLength(1);
    await deleteAttachment(a, att.id);
    expect(await listAttachments(a, "ORDER", o.id)).toHaveLength(0);
  });
});

describe("калькуляции", () => {
  it("строки из справочника и вручную, перевод в заказ-наряд закрывает калькуляцию", async () => {
    const { a, b, c, v, oil } = await setup();
    const w = await createWork(a, { groupId: await wg(a), name: "Замена масла", normHours: 0.5 });
    const e = await createEstimate(a, { clientId: c.id, vehicleId: v.id });
    await expect(createEstimate(b, { clientId: c.id })).rejects.toBeInstanceOf(NotFoundError);
    await addEstimateLineFromCatalog(a, e.id, { kind: "WORK", refId: w.id, discount: 10 });
    await addEstimateLineFromCatalog(a, e.id, { kind: "ITEM", refId: oil.id, qty: 4 });
    await addEstimateLine(a, e.id, { kind: "ITEM", name: "Фильтр", qty: 1, price: 50000 });
    // 0,5 н/ч × 2000 − 10% = 900 ₽; 4 × 900 = 3600 ₽; фильтр 500 ₽
    expect((await getEstimate(a, e.id)).totals).toEqual({ works: 90000, items: 410000, total: 500000 });

    await deleteWork(a, w.id); // работу удалили из справочника после составления калькуляции
    const o = await estimateToOrder(a, e.id);
    const full = await getOrder(a, o.id);
    expect(full.totals.total).toBe(500000);
    expect(full.vehicleId).toBe(v.id);
    expect(full.items.find((i) => i.name === oil.name)?.productId).toBe(oil.id);
    expect(full.works[0]).toMatchObject({ name: "Замена масла", workId: null });
    const after = await getEstimate(a, e.id);
    expect(after).toMatchObject({ status: "ACCEPTED", orderId: o.id });
    await expect(addEstimateLine(a, e.id, { kind: "WORK", name: "x", price: 1 })).rejects.toThrow("уже создан");
    await expect(estimateToOrder(a, e.id)).rejects.toThrow("уже создан");
  });
});

describe("рекомендации", () => {
  it("переносит вместе работы и запчасти в существующий или новый ЗН выбранного автомобиля", async () => {
    const { a, b, c, v, oil } = await setup();
    const open = await createOrder(a, { clientId: c.id, vehicleId: v.id });
    const completed = await createOrder(a, { clientId: c.id, vehicleId: v.id });
    await addWork(a, completed.id, { name: "Осмотр", normHours: 1, price: 10000, ...await orderStaff(a) });
    await postOrder(a, completed.id);
    const otherCar = await addVehicle(a, c.id, { make: "Kia", model: "Sportage" });
    const other = await createOrder(a, { clientId: c.id, vehicleId: otherCar.id });
    const line = await addRecommendationLine(a, { kind: "WORK", name: "Диагностика", qty: 1, price: 120000 }, { orderId: open.id });
    const item = await addItemFromCatalog(a, open.id, { refId: oil.id, qty: 2 });
    const [part] = await changeOrderLines(a, open.id, "ITEM", "RECOMMEND", [item.id]);
    const documentId = line.documentId;
    const ids = [line.id, part.id];
    const stock = await stockBalances(a);

    expect((await recommendationOrderChoices(a, documentId)).map((order) => order.id)).toEqual([open.id]);
    await expect(recommendationOrderChoices(b, documentId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(transferRecommendationsToOrder(a, documentId, completed.id, ids)).rejects.toThrow("проведён");
    await expect(transferRecommendationsToOrder(a, documentId, other.id, ids)).rejects.toThrow("другому автомобилю");
    await expect(transferRecommendationsToOrder(a, documentId, null, [...ids, "missing"])).rejects.toBeInstanceOf(NotFoundError);
    expect((await recommendationOrderChoices(a, documentId)).map((order) => order.id)).toEqual([open.id]);
    expect((await vehicleRecommendations(a, v.id))?.lines).toHaveLength(2);

    await expect(transferRecommendationsToOrder(a, documentId, open.id, ids)).resolves.toBe(open.id);
    const order = await getOrder(a, open.id);
    expect(order.works.map((work) => work.name)).toEqual([line.name]);
    expect(order.items.map((part) => part.productId)).toEqual([oil.id]);
    expect((await vehicleRecommendations(a, v.id))?.lines).toHaveLength(0);

    const [work] = await changeOrderLines(a, open.id, "WORK", "RECOMMEND", [order.works[0].id]);
    const [replenished] = await changeOrderLines(a, open.id, "ITEM", "RECOMMEND", [order.items[0].id]);
    const selected = [work.id, replenished.id];
    const results = await Promise.allSettled([
      transferRecommendationsToOrder(a, documentId, null, selected),
      transferRecommendationsToOrder(a, documentId, null, selected),
    ]);
    const created = results.filter((result) => result.status === "fulfilled");
    expect(created).toHaveLength(1);
    const newOrder = await getOrder(a, created[0].value);
    expect(newOrder).toMatchObject({ clientId: c.id, vehicleId: v.id, status: "DRAFT" });
    expect(newOrder.works.map((work) => work.name)).toEqual([line.name]);
    expect(newOrder.items.map((part) => part.productId)).toEqual([oil.id]);
    expect(await recommendationOrderChoices(a, documentId)).toHaveLength(2);
    expect((await vehicleRecommendations(a, v.id))?.lines).toHaveLength(0);
    expect(await stockBalances(a)).toEqual(stock);
  });

  it("пополняет один документ автомобиля из разных ЗН и переносит выбранные строки без складских движений", async () => {
    const { a, b, c, v, oil } = await setup();
    const manager = await createEmployee(a, { name: "Ирина", kind: "MANAGER" });
    const o1 = await createOrder(a, { clientId: c.id, vehicleId: v.id, managerId: manager.id });
    const o2 = await createOrder(a, { clientId: c.id, vehicleId: v.id });
    const otherCar = await addVehicle(a, c.id, { make: "Kia", model: "Sportage" });
    const other = await createOrder(a, { clientId: c.id, vehicleId: otherCar.id });
    const withoutCar = await createOrder(a, { clientId: c.id });
    const brake = await addWork(a, o1.id, { name: "Замена колодок", normHours: 1, price: 200000, discount: 10 });
    const polish = await addWork(a, o2.id, { name: "Полировка", normHours: 2, price: 50000 });
    const stock = await stockBalances(a);

    await Promise.all([
      changeOrderLines(a, o1.id, "WORK", "RECOMMEND", [brake.id]),
      changeOrderLines(a, o2.id, "WORK", "RECOMMEND", [polish.id]),
    ]);
    const document = (await vehicleRecommendations(a, v.id))!;
    expect(document.lines.map((line) => line.name).sort()).toEqual(["Замена колодок", "Полировка"]);
    expect(document.lines.map((line) => line.position)).toEqual([0, 1]);
    expect(await getOrder(a, o1.id)).toMatchObject({ works: [] });
    expect(await getOrder(a, o2.id)).toMatchObject({ works: [] });
    expect(await listRecommendationDocuments(a, { q: "Rio колод", managerId: manager.id })).toHaveLength(1);
    expect(await listRecommendationDocuments(a, { q: "Rio Иванов" })).toEqual([
      expect.objectContaining({ vehicle: expect.objectContaining({ client: { name: c.name } }) }),
    ]);
    expect(await listRecommendationDocuments(a, { to: "2000-01-01" })).toHaveLength(0);
    expect(await listRecommendationDocuments(b)).toHaveLength(0);
    expect(await vehicleRecommendations(a, otherCar.id)).toBeNull();

    const item = await addItemFromCatalog(a, o1.id, { refId: oil.id, qty: 2 });
    const [part] = await changeOrderLines(a, o1.id, "ITEM", "RECOMMEND", [item.id]);
    const manual = await addRecommendationLine(a, { kind: "ITEM", name: "Щётки", qty: 2, price: 80000 }, { documentId: document.id });
    expect(manual.documentId).toBe(document.id);
    expect(await getOrder(a, o1.id)).toMatchObject({ items: [] });
    expect(await stockBalances(a)).toEqual(stock);

    await expect(changeRecommendationLines(a, { documentId: document.id, orderId: other.id }, "ITEM", "MOVE", [part.id])).rejects.toThrow("другому автомобилю");
    await expect(changeRecommendationLines(a, { documentId: document.id, orderId: withoutCar.id }, "ITEM", "MOVE", [part.id])).rejects.toThrow("Выберите автомобиль");
    await expect(changeRecommendationLines(b, { documentId: document.id }, "ITEM", "REMOVE", [part.id])).rejects.toBeInstanceOf(NotFoundError);

    await changeRecommendationLines(a, { documentId: document.id, orderId: o2.id }, "ITEM", "COPY", [manual.id]);
    const added = (await vehicleRecommendations(a, v.id))!.lines.filter((line) => line.kind === "ITEM");
    expect(added.map((line) => line.name)).toEqual([oil.name, "Щётки", "Щётки"]);
    await changeRecommendationLines(a, { documentId: document.id }, "ITEM", "REMOVE", added.slice(1).map((line) => line.id));
    await changeRecommendationLines(a, { documentId: document.id, orderId: o2.id }, "ITEM", "MOVE", [part.id, part.id]);
    const returned = await getOrder(a, o2.id);
    expect(returned.items[0]).toMatchObject({ productId: oil.id, price: item.price, discount: item.discount, unit: "л" });
    expect(Number(returned.items[0].qty)).toBe(2);
    expect((await vehicleRecommendations(a, v.id))!.lines.every((line) => line.kind === "WORK")).toBe(true);
    expect(await stockBalances(a)).toEqual(stock);
  });
});

describe("требования на запчасти", () => {
  it("строки копятся в одном требовании, выдача добавляет товары в наряд", async () => {
    const { a, b, c, oil, userId } = await setup();
    const o = await createOrder(a, { clientId: c.id });
    const r1 = await requestPart(a, o.id, userId, { productId: oil.id, qty: 2 });
    const r2 = await requestPart(a, o.id, userId, { productId: oil.id, qty: 1.5 });
    expect(r2.id).toBe(r1.id);
    await expect(requestPart(b, o.id, null, { productId: oil.id, qty: 1 })).rejects.toBeInstanceOf(NotFoundError);
    const [req] = await listPartsRequests(a, "NEW");
    expect(Number(req.lines[0].qty)).toBe(3.5);
    expect(req.requestedBy?.name).toBe("Анна");

    await issueRequest(a, req.id);
    const items = (await getOrder(a, o.id)).items;
    expect(items).toEqual([expect.objectContaining({ productId: oil.id, price: 90000, discount: 10 })]);
    expect(Number(items[0].qty)).toBe(3.5);
    await expect(issueRequest(a, req.id)).rejects.toThrow("обработано");

    // новое требование после выдачи — отдельный документ; отклонение не трогает наряд
    const r3 = await requestPart(a, o.id, userId, { productId: oil.id, qty: 1 });
    expect(r3.id).not.toBe(req.id);
    await cancelRequest(a, r3.id);
    expect((await getOrder(a, o.id)).items).toHaveLength(1);

    const { managerId } = await orderStaff(a);
    await assignOrderLineEmployee(a, o.id, items[0].id, { kind: "ITEM", role: "MANAGER", employeeId: managerId });
    await postOrder(a, o.id);
    await expect(requestPart(a, o.id, userId, { productId: oil.id, qty: 1 })).rejects.toThrow("проведён");
  });
});

describe("сводка и журнал документов", () => {
  it("себестоимость, вознаграждения, прибыль; журнал по всем видам документов", async () => {
    const { a, b, c, oil } = await setup();
    const master = await createEmployee(a, { name: "Пётр", workPercent: 40 });
    const manager = await createEmployee(a, { name: "Ольга", kind: "MANAGER", salesPercent: 5 });
    const o = await createOrder(a, { clientId: c.id, managerId: manager.id });
    await addWork(a, o.id, { name: "Замена масла", normHours: 1, price: 300000, executorId: master.id, managerId: manager.id });
    await requestPart(a, o.id, null, { productId: oil.id, qty: 4 });
    await issueRequest(a, (await listPartsRequests(a))[0].id);
    const issued = (await getOrder(a, o.id)).items[0];
    await assignOrderLineEmployee(a, o.id, issued.id, { kind: "ITEM", role: "MANAGER", employeeId: manager.id });
    await addItem(a, o.id, { name: "Ветошь", qty: 1, price: 10000, managerId: manager.id });
    // работы 3000; товары 4 × 900 − 10% = 3240 + 100 = 3340; итого 6340 ₽
    const draft = await orderSummary(a, o.id);
    expect(draft).toMatchObject({ cost: 200000, executors: 120000, manager: 31700, profit: 634000 - 200000 - 120000 - 31700, manualItems: true });
    expect(draft.itemsToWorks).toBe(1.11);
    await postOrder(a, o.id);
    expect((await orderSummary(a, o.id)).cost).toBe(200000);

    await createEstimate(a, { clientId: c.id });
    const types = (await documentJournal(a, ALL)).map((d) => d.number).sort();
    expect(types).toEqual(["К-1", "ЗН-1", "ПН-1", "ТР-1"].sort());
    expect((await documentJournal(a, ALL, "receipt")).map((d) => d.number)).toEqual(["ПН-1"]);
    expect(await documentJournal(b, ALL)).toHaveLength(0);
  });
});
