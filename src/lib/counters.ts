import type { Prisma } from "@prisma/client";

// Имена моделей и ключи счётчиков различаются у списаний.
export const documentCounters = {
  workOrder: "workOrder", receipt: "receipt", sale: "sale", estimate: "estimate",
  partsRequest: "partsRequest", supplierOrder: "supplierOrder", writeOff: "writeoff", inventory: "inventory",
} as const;

/** Следующий номер документа в пределах компании. Вызывать внутри транзакции. */
export async function nextNumber(
  tx: Prisma.TransactionClient,
  companyId: string,
  key: (typeof documentCounters)[keyof typeof documentCounters],
): Promise<number> {
  const c = await tx.counter.upsert({
    where: { companyId_key: { companyId, key } },
    create: { companyId, key, value: 1 },
    update: { value: { increment: 1 } },
  });
  return c.value;
}
