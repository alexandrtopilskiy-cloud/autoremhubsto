"use server";

import { revalidatePath } from "next/cache";
import { run, type FormState } from "@/lib/actions";
import { UserError } from "@/lib/errors";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { confirmPlatformPassword } from "@/lib/services/platform-admin";
import { deleteWorkshopDocuments } from "@/lib/services/workshop-documents";
import { prepareWorkshopReset, resetWorkshopData } from "@/lib/services/workshop-reset";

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

export async function resetWorkshopDataAction(companyId: string, digest: string, _: FormState, fd: FormData) {
  const actor = await requirePlatformAdmin();
  const result = await run(async () => {
    if (fd.get("confirmation") !== "Очистить всё") throw new UserError("Введите «Очистить всё» точно как указано");
    if (fd.get("backupConfirmed") !== "on") throw new UserError("Подтвердите создание резервной копии базы");
    await confirmPlatformPassword(actor.userId, fd.get("administratorPassword"));
    await resetWorkshopData(companyId, digest);
  });
  if (result?.ok) revalidatePath("/app", "layout");
  return result;
}

export async function prepareWorkshopResetAction(companyId: string, digest: string, _: FormState, fd: FormData) {
  const actor = await requirePlatformAdmin();
  const result = await run(async () => {
    await confirmPlatformPassword(actor.userId, fd.get("administratorPassword"));
    await prepareWorkshopReset(companyId, digest);
  });
  if (result?.ok) revalidatePath("/app", "layout");
  return result;
}
