"use server";

import { revalidatePath } from "next/cache";
import type { LineKind } from "@prisma/client";
import { fields, num, rub, run, type FormState } from "@/lib/actions";
import { requireSession } from "@/lib/auth";
import { formatDate, orderNo } from "@/lib/format";
import { guarded } from "@/lib/guard";
import { ORDER_PROGRESS, orderProgress } from "@/lib/order-progress";
import { assertCan, assertFlag } from "@/lib/permissions";
import {
  addRecommendationLine, changeRecommendationLines, recommendationOrderChoices,
  transferRecommendationsToOrder, type RecommendationOperation,
} from "@/lib/services/recommendations";

type Target = { documentId: string } | { orderId: string };

function refreshRecommendations() {
  revalidatePath("/app/recommendations");
  revalidatePath("/app/recommendations/[id]", "page");
  revalidatePath("/app/orders/[id]", "page");
}

export async function addRecommendationLineAction(target: Target, kind: LineKind, _: FormState, fd: FormData) {
  const state = await guarded("orders", "EDIT", "/app/recommendations", (companyId, session) => {
    const hasPrice = Boolean(fd.get("price")?.toString().trim());
    if (hasPrice) assertFlag(session.perms, "prices");
    return addRecommendationLine(companyId, {
      ...fields(fd), kind, qty: num(fd, "qty"), price: hasPrice ? rub(fd, "price", "Цена") : 0,
    }, target);
  });
  if (state?.ok) refreshRecommendations();
  return state;
}

export async function changeRecommendationLinesAction(
  documentId: string, orderId: string | undefined, kind: LineKind, operation: RecommendationOperation, ids: string[],
) {
  const state = await guarded("orders", "EDIT", "/app/recommendations", (companyId) =>
    changeRecommendationLines(companyId, { documentId, orderId }, kind, operation, ids),
  );
  if (state?.ok) refreshRecommendations();
  return state;
}

export async function recommendationOrderChoicesAction(documentId: string) {
  const session = await requireSession();
  let orders: { id: string; label: string }[] = [];
  const state = await run(async () => {
    assertCan(session.perms, "orders", "EDIT");
    const now = new Date();
    orders = (await recommendationOrderChoices(session.companyId, documentId)).map((order) => ({
      id: order.id,
      label: [orderNo(order.number, order.numberPrefix, session.documentFormat), formatDate(order.acceptedAt),
        ORDER_PROGRESS[orderProgress(order, now)], order.reason].filter(Boolean).join(" · "),
    }));
  });
  return { error: state?.error, orders };
}

export async function transferRecommendationsToOrderAction(documentId: string, targetOrderId: string | null, ids: string[]) {
  let orderId: string | undefined;
  const state = await guarded("orders", "EDIT", "/app/recommendations", async (companyId, session) => {
    if (targetOrderId === null) assertCan(session.perms, "orders", "CREATE");
    orderId = await transferRecommendationsToOrder(companyId, documentId, targetOrderId, ids);
  });
  if (state?.ok) {
    refreshRecommendations();
    revalidatePath("/app/orders");
  }
  return { error: state?.error, orderId };
}
