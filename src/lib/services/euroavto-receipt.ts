import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
import { UserError } from "@/lib/errors";

export type SelectedEuroavtoPart = {
  id: string;
  orderId: string;
  article: string;
  brand: string;
  name: string;
  qty: number;
  price: number; // В рублях (как приходит из API)
};

export async function createReceiptFromEuroavtoParts(parts: SelectedEuroavtoPart[]) {
  const s = await requireSession();
  assertCan(s.perms, "stock", "CREATE");

  if (parts.length === 0) throw new UserError("Не выбрано ни одной позиции");

  // 1. Поставщик
  let supplier = await prisma.supplier.findFirst({
    where: { companyId: s.companyId, name: "ЕвроАвто" },
  });
  if (!supplier) {
    supplier = await prisma.supplier.create({
      data: { companyId: s.companyId, name: "ЕвроАвто" },
    });
  }

  // 2. Номер прихода
  const counter = await prisma.counter.upsert({
    where: { companyId_key: { companyId: s.companyId, key: "receipt" } },
    create: { companyId: s.companyId, key: "receipt", value: 1 },
    update: { value: { increment: 1 } },
  });

  // 3. Строки
  const lines = [];
  let totalSum = 0;

  for (const part of parts) {
    // Ищем товар по артикулу и бренду
    let product = await prisma.product.findFirst({
      where: {
        companyId: s.companyId,
        article: part.article,
        brand: part.brand,
      },
    });

    if (!product) {
      product = await prisma.product.create({
        data: {
          companyId: s.companyId,
          name: part.name,
          article: part.article,
          brand: part.brand,
          price: Math.round(part.price * 100), // Цена продажи = закупке (в копейках)
          unit: "шт",
        },
      });
    }

    const cost = Math.round(part.price * 100); // Переводим рубли в копейки
    totalSum += cost * part.qty;

    lines.push({
      productId: product.id,
      qty: part.qty,
      cost: cost,
    });
  }

  const orderIds = Array.from(new Set(parts.map(p => p.orderId))).join(", ");

  // 4. Создаем приход
  const receipt = await prisma.receipt.create({
    data: {
      companyId: s.companyId,
      number: counter.value,
      status: "DRAFT",
      supplierId: supplier.id,
      supplierDoc: `Заказы ЕвроАвто: ${orderIds}`,
      total: totalSum,
      lines: { create: lines },
    },
  });

  return receipt.id;
}
