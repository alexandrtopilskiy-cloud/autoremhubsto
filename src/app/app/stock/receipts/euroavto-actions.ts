"use server";

import { fetchEuroavtoOrders } from "@/lib/services/euroavto";
import { createReceiptFromEuroavtoParts } from "@/lib/services/euroavto-receipt";
import { type SelectedEuroavtoPart } from "@/lib/services/euroavto-receipt";

export async function getEuroavtoOrdersAction() {
  try {
    const orders = await fetchEuroavtoOrders();
    return { success: true, orders };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createEuroavtoReceiptAction(parts: SelectedEuroavtoPart[]) { // можно уточнить тип SelectedEuroavtoPart
  try {
    const receiptId = await createReceiptFromEuroavtoParts(parts);
    return { success: true, receiptId };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
