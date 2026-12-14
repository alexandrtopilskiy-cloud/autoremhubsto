"use server";

import { receiptNo } from "@/lib/format";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
import { addItemFromCatalogAction } from "./actions";

export async function getRecentReceiptsAction() {
  const s = await requireSession();
  assertCan(s.perms, "orders", "VIEW");
  assertCan(s.perms, "stock", "VIEW");

  const receipts = await prisma.receipt.findMany({
    where: { companyId: s.companyId, status: "POSTED" },
    orderBy: { date: "desc" },
    take: 20,
    include: {
      supplier: true,
      lines: {
        include: {
          product: true,
        },
      },
    },
  });

  // Очищаем данные от Decimal и других несериализуемых типов
  const plainReceipts = JSON.parse(JSON.stringify(receipts.map((receipt) => ({
    ...receipt, numberLabel: (s.branchPrefix || s.documentFormat.documentNumberWidth) ? receiptNo(receipt.number, receipt.numberPrefix, s.documentFormat) : `№${receipt.number}`,
  }))));

  return { success: true, receipts: plainReceipts };
}

export async function addMultipleItemsFromReceiptAction(
  orderId: string, 
  items: { productId: string; qty: number; cost: number }[]
) {
  // Проходимся по каждому товару и вызываем ваш существующий экшен
  for (const item of items) {
    const fd = new FormData();
    fd.append("refId", item.productId);
    fd.append("qty", item.qty.toString());
    // Если нужно передать себестоимость, добавьте её в fd (если ваш экшен это поддерживает)
    
    // Вызываем экшен (передаем undefined как prevState)
    await addItemFromCatalogAction(orderId, undefined as unknown as import("@/lib/actions").FormState, fd);
  }
  
  return { success: true };
}
