"use server";

import { revalidatePath } from "next/cache";
import { run, type FormState } from "@/lib/actions";
import { UserError } from "@/lib/errors";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { confirmPlatformPassword } from "@/lib/services/platform-admin";
import { deleteWorkshopDocuments } from "@/lib/services/workshop-documents";

export async function deleteWorkshopDocumentsAction(
  filter: Parameters<typeof deleteWorkshopDocuments>[0],
  digest: string,
  _: FormState,
  fd: FormData,
) {
  const actor = await requirePlatformAdmin();
  const result = await run(async () => {
    if (fd.get("confirmation") !== "Удали") throw new UserError("Введите слово «Удали» точно как указано");
    await confirmPlatformPassword(actor.userId, fd.get("administratorPassword"));
    await deleteWorkshopDocuments(filter, digest);
  });
  if (result?.ok) revalidatePath("/app", "layout");
  return result;
}
