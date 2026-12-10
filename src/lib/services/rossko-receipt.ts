import { parseRub } from "@/lib/money";
import { requireSession } from "@/lib/auth";
import { assertCan, assertFlag } from "@/lib/permissions";
import { RosskoPart } from "./rossko-types";
import { OFFLINE_READ_ONLY_MESSAGE, UserError } from "@/lib/errors";
import { createImportedReceipt } from "./stock";

// Выбранная позиция, которую мы передаем с клиента
export type SelectedRosskoPart = RosskoPart & {
  orderId: number;
  orderDate: string;
};

export async function createReceiptFromRosskoParts(parts: SelectedRosskoPart[]) {
  const s = await requireSession();
  if (s.cloudReadOnly) throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
  assertCan(s.perms, "stock", "CREATE");
  assertFlag(s.perms, "costs");
  const orderIds = [...new Set(parts.map((part) => part.orderId))].join(", ");
  const receipt = await createImportedReceipt(s.companyId, "Rossko", `Заказы Rossko: ${orderIds}`, parts.map((part) => ({
    name: part.name, brand: part.brand ?? "", article: part.partnumber ?? "", qty: part.count, cost: parseRub(part.price),
  })));
  return receipt.id;
}
