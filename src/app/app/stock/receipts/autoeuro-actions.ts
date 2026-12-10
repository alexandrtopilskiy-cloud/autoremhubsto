"use server";

import { fetchAutoeuroOrders } from "@/lib/services/autoeuro";
import { createReceiptFromAutoeuroParts } from "@/lib/services/autoeuro-receipt";
import { SelectedAutoeuroPart } from "@/lib/services/autoeuro-receipt";

export async function getAutoeuroOrdersAction() {
  try {
    const orders = await fetchAutoeuroOrders();
    return { success: true, orders };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createAutoeuroReceiptAction(parts: SelectedAutoeuroPart[]) {
  try {
    const receiptId = await createReceiptFromAutoeuroParts(parts);
    return { success: true, receiptId };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
