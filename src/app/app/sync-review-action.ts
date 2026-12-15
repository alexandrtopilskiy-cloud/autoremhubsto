"use server";

import { requireSession } from "@/lib/auth";
import { submitReview } from "@/lib/services/sync-review";
import { UserError } from "@/lib/errors";

export async function resolveSyncReview(input: unknown) {
  const session = await requireSession();
  if (!session.isOfflineMaster || session.role !== "OWNER" || !session.cloudReadOnly) {
    return { error: "Решение доступно только мастеру этой СТО во время сверки." };
  }
  try {
    await submitReview(session, input);
    return { error: null };
  } catch (error) {
    if (error instanceof UserError) return { error: error.message };
    return { error: "Не удалось сохранить решение. Повторите попытку." };
  }
}
