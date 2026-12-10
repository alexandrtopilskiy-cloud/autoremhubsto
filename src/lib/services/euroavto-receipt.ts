import { requireSession } from "@/lib/auth";
import { assertCan, assertFlag } from "@/lib/permissions";
import { OFFLINE_READ_ONLY_MESSAGE, UserError } from "@/lib/errors";
import { createImportedReceipt } from "./stock";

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
  if (s.cloudReadOnly) throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
  assertCan(s.perms, "stock", "CREATE");
  assertFlag(s.perms, "costs");
  const orderIds = [...new Set(parts.map((part) => part.orderId))].join(", ");
  const receipt = await createImportedReceipt(s.companyId, "ЕвроАвто", `Заказы ЕвроАвто: ${orderIds}`, parts.map((part) => ({
    name: part.name, brand: part.brand ?? "", article: part.article ?? "", qty: part.qty, cost: Math.round(part.price * 100),
  })));
  return receipt.id;
}
