"use server";

import { revalidatePath } from "next/cache";
import type { LineKind } from "@prisma/client";
import { fields, num, rub, type FormState } from "@/lib/actions";
import { guarded } from "@/lib/guard";
import { assertFlag } from "@/lib/permissions";
import { addRecommendationLine, changeRecommendationLines, type RecommendationOperation } from "@/lib/services/recommendations";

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
