"use server";

import { revalidatePath } from "next/cache";

import { fetchEuroavtoOrders, fetchEuroavtoCarts, fetchEuroavtoCartItems } from "@/lib/services/euroavto";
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
    revalidatePath("/app/stock/receipts");
    revalidatePath("/app/catalog/products");
    return { success: true, receiptId };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getEuroavtoCartsAction() {
  try {
    const carts = await fetchEuroavtoCarts();
    return { success: true, carts };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getEuroavtoCartItemsAction(cartId: string) {
  try {
    const data = await fetchEuroavtoCartItems(cartId);
    return { success: true, data };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
