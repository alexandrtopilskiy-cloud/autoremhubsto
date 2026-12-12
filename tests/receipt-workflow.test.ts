import { expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { createCashbox } from "@/lib/services/cash";
import { PRESETS } from "@/lib/permissions";
import { createReceiptFromRosskoParts } from "@/lib/services/rossko-receipt";
import { createReceiptFromEuroavtoParts } from "@/lib/services/euroavto-receipt";
import { createProduct } from "@/lib/services/catalog";
import {
  addReceiptPayment, createImportedReceipt, getReceipt, postReceipt, stockBalances, unpostReceipt, updateReceipt,
} from "@/lib/services/stock";

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireSession }));

it("проводит приход поставщика в склад, показывает позиции за пределами первых 500 и учитывает оплату в кассе", async () => {
  const { company } = await registerCompany({
    name: "Владелец", companyName: "Тест прихода", email: "receipt-test@example.test", password: "password123",
  });
  const companyId = company.id;
  const product = await createProduct(companyId, { name: "Якорь стартера", article: "AB-10", brand: "Bosch" });
  await prisma.product.createMany({ data: Array.from({ length: 501 }, (_, i) => ({ companyId, name: `А-товар ${i}` })) });
  const part = { name: "Деталь поставщика", article: " ab-10 ", brand: " BOSCH ", qty: 2, cost: 8000 };
  requireSession.mockResolvedValue({ companyId, perms: PRESETS.OWNER, cloudReadOnly: false });
  const rosskoId = await createReceiptFromRosskoParts([{
    guid: "rossko-part", orderId: 1, orderDate: "2026-12-10", partnumber: part.article, brand: part.brand,
    name: part.name, count: part.qty, price: "80,00", status: 1, delivery: 0,
  }]);
  const euroavtoId = await createReceiptFromEuroavtoParts([{
    id: "euroavto-part", orderId: "2", article: part.article, brand: part.brand, name: part.name, qty: 1, price: 110,
  }]);
  const [rossko, euroavto] = await Promise.all([getReceipt(companyId, rosskoId), getReceipt(companyId, euroavtoId)]);
  await expect(createImportedReceipt(companyId, "Rossko", "3", [{ ...part, qty: 0 }])).rejects.toThrow("Количество");
  expect(await prisma.receipt.count({ where: { companyId } })).toBe(2);

  expect((await getReceipt(companyId, rossko.id)).lines[0].productId).toBe(product.id);
  expect((await stockBalances(companyId, "AB-10"))[0].qty).toBe(0);
  const postResults = await Promise.allSettled([postReceipt(companyId, rossko.id), postReceipt(companyId, rossko.id)]);
  expect(postResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await postReceipt(companyId, euroavto.id);
  expect((await stockBalances(companyId, undefined, { all: true })).find(({ id }) => id === product.id))
    .toMatchObject({ qty: 3, cost: 9000 });
  await unpostReceipt(companyId, euroavto.id);
  expect((await stockBalances(companyId, "AB-10"))[0].qty).toBe(2);

  const cashbox = await createCashbox(companyId, { name: "Счёт", kind: "BANK" });
  const payment = await addReceiptPayment(companyId, rossko.id, { cashboxId: cashbox.id, amount: 6000, comment: "Предоплата" });
  expect(payment).toMatchObject({ receiptId: rossko.id, supplierId: rossko.supplierId, amount: -6000 });
  expect(await getReceipt(companyId, rossko.id)).toMatchObject({ total: 16000, paid: 6000, due: 10000 });
  await unpostReceipt(companyId, rossko.id);
  await expect(updateReceipt(companyId, rossko.id, { supplierId: euroavto.supplierId })).rejects.toThrow("Поставщика нельзя изменить");
  expect(await getReceipt(companyId, rossko.id)).toMatchObject({ paid: 6000 });
});

it("отбирает ненулевые остатки по артикулу и производителю, включая отрицательные остатки", async () => {
  const { company: { id: companyId } } = await registerCompany({
    name: "Владелец", companyName: "Склад", email: "report-stock@example.test", password: "password123",
  });
  const fixtures = [
    { name: "Остаток", article: "ABC-1", brand: "Bosch", quantities: [3] },
    { name: "Ноль", article: "ABC-2", brand: "Bosch", quantities: [2, -2] },
    { name: "Минус", article: "ABC-3", brand: "Bosch", quantities: [1, -3] },
    { name: "Другой бренд", article: "ABC-4", brand: "Valeo", quantities: [2] },
    { name: "Без движений", article: "ABC-5", brand: "Bosch", quantities: [] },
  ];
  for (const { quantities, ...data } of fixtures) {
    const product = await createProduct(companyId, data);
    await prisma.stockMove.createMany({
      data: quantities.map((qty, index) => ({
        companyId, productId: product.id, qty, cost: 8000, kind: qty > 0 ? "RECEIPT" : "ORDER", docId: `${product.id}-${index}`,
      })),
    });
  }
  const rows = await stockBalances(companyId, undefined, { article: "abc-", brand: "bosch", nonzero: true, all: true });
  expect(rows.map(({ article, qty, value }) => ({ article, qty, value })).sort((a, b) => a.article!.localeCompare(b.article!))).toEqual([
    { article: "ABC-1", qty: 3, value: 24000 },
    { article: "ABC-3", qty: -2, value: -16000 },
  ]);
});
