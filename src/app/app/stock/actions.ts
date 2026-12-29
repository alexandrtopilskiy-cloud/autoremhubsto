"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { SessionCtx } from "@/lib/auth";
import { fields, num, rub, type FormState } from "@/lib/actions";
import { guarded } from "@/lib/guard";
import { resolveProductId } from "@/lib/services/catalog";
import { assertCan, assertFlag, type Level } from "@/lib/permissions";
import {
  addReceiptLine,
  addReceiptPayment,
  createReceipt,
  createSupplier,
  postReceipt,
  removeReceiptLine,
  unpostReceipt,
  updateReceipt,
  updateSupplier,
} from "@/lib/services/stock";
import { cancelRequest, issueRequest, returnIssuedPart } from "@/lib/services/parts-requests";

/** Действие склада; costs — документ показывает закупочные цены. */
async function op(
  path: string,
  fn: (companyId: string, s: SessionCtx) => Promise<unknown>,
  level: Level = "EDIT",
  costs = false,
): Promise<FormState> {
  return guarded("stock", level, path, async (c, s) => {
    if (costs) assertFlag(s.perms, "costs");
    await fn(c, s);
  });
}

export async function createSupplierAction(_: FormState, fd: FormData) {
  return op("/app/stock/suppliers", (c) => createSupplier(c, fields(fd)), "CREATE");
}
export async function updateSupplierAction(id: string, _: FormState, fd: FormData) {
  return op(`/app/stock/suppliers/${id}`, (c) => updateSupplier(c, id, fields(fd)));
}

export async function createReceiptAction(_: FormState, fd: FormData): Promise<FormState> {
  let id: string | undefined;
  const res = await op("/app/stock/receipts", async (c) => {
    id = (await createReceipt(c, fields(fd))).id;
  }, "CREATE", true);
  if (!id) return res;
  redirect(`/app/stock/receipts/${id}`);
}

const rp = (id: string) => `/app/stock/receipts/${id}`;

export async function updateReceiptAction(id: string, _: FormState, fd: FormData) {
  return op(rp(id), (c) => updateReceipt(c, id, fields(fd)), "EDIT", true);
}
export async function addReceiptLineAction(id: string, _: FormState, fd: FormData) {
  return op(rp(id), async (c) =>
    addReceiptLine(c, id, { productId: await resolveProductId(c, fields(fd)), qty: num(fd, "qty"), cost: rub(fd, "cost", "Закупочная цена") }),
    "EDIT", true,
  );
}
export async function removeReceiptLineAction(id: string, lineId: string) {
  return op(rp(id), (c) => removeReceiptLine(c, id, lineId), "EDIT", true);
}
async function changeReceiptPosting(id: string, post: boolean) {
  const result = await op(rp(id), (c) => post ? postReceipt(c, id) : unpostReceipt(c, id), "FULL", true);
  if (result?.ok) {
    revalidatePath("/app/stock/receipts");
    revalidatePath("/app/reports/stock");
    revalidatePath("/app/catalog/products/[id]", "page");
  }
  return result;
}

export async function postReceiptAction(id: string) {
  return changeReceiptPosting(id, true);
}

export async function unpostReceiptAction(id: string) {
  return changeReceiptPosting(id, false);
}

export async function addReceiptPaymentAction(id: string, _: FormState, fd: FormData) {
  const result = await guarded("cash", "CREATE", rp(id), (companyId, session) => {
    assertCan(session.perms, "stock", "VIEW");
    assertFlag(session.perms, "costs");
    return addReceiptPayment(companyId, id, { ...fields(fd), amount: rub(fd, "amount", "Сумма") });
  });
  if (result?.ok) {
    revalidatePath("/app/cash");
    revalidatePath("/app/cash/flow");
    revalidatePath("/app/reports");
  }
  return result;
}

function refreshRequestDocuments(result: FormState) {
  if (result?.ok) {
    revalidatePath("/app/orders/[id]", "page");
    revalidatePath("/app/orders");
    revalidatePath("/app/reports/stock");
    revalidatePath("/app/reports/[kind]", "page");
    revalidatePath("/app/catalog/products/[id]", "page");
  }
  return result;
}

export async function issueRequestAction(id: string) {
  return refreshRequestDocuments(await op("/app/stock/requests", (c) => issueRequest(c, id)));
}

export async function cancelRequestAction(id: string) {
  return refreshRequestDocuments(await op("/app/stock/requests", (c) => cancelRequest(c, id), "FULL"));
}

export async function returnIssuedPartAction(id: string, lineId: string, _: FormState, fd: FormData) {
  return refreshRequestDocuments(await op("/app/stock/requests", (c) => returnIssuedPart(c, id, lineId, num(fd, "qty"))));
}
