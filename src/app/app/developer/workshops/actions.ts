"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fields, run, type FormState } from "@/lib/actions";
import { UserError } from "@/lib/errors";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { emergencyResetOfflineReserve } from "@/lib/services/platform-offline-reset";
import {
  changeWorkshopBlock, changeWorkshopMemberBlock, confirmPlatformPassword, deletePlatformWorkshop,
  resetWorkshopMemberPassword, WORKSHOPS_PATH,
} from "@/lib/services/platform-admin";

export async function setWorkshopBlockedAction(companyId: string, blocked: boolean) {
  const actor = await requirePlatformAdmin();
  const result = await run(async () => {
    if (companyId === actor.companyId) throw new UserError("Нельзя заблокировать СТО, в которой открыт ваш кабинет");
    await changeWorkshopBlock(companyId, blocked);
  });
  if (result?.ok) {
    revalidatePath(WORKSHOPS_PATH);
    revalidatePath(`${WORKSHOPS_PATH}/${companyId}`);
  }
  return result;
}

export async function setWorkshopMemberBlockedAction(companyId: string, memberId: string, blocked: boolean) {
  const actor = await requirePlatformAdmin();
  const result = await run(() => changeWorkshopMemberBlock(companyId, memberId, actor.userId, blocked));
  if (result?.ok) revalidatePath(`${WORKSHOPS_PATH}/${companyId}`);
  return result;
}

export async function resetWorkshopPasswordAction(companyId: string, memberId: string, _: FormState, fd: FormData) {
  const actor = await requirePlatformAdmin();
  return run(async () => {
    await confirmPlatformPassword(actor.userId, fd.get("administratorPassword"));
    await resetWorkshopMemberPassword(companyId, memberId, actor.userId, fields(fd));
  });
}

export async function deleteWorkshopAction(companyId: string, _: FormState, fd: FormData) {
  const actor = await requirePlatformAdmin();
  const result = await run(async () => {
    if (companyId === actor.companyId) throw new UserError("Нельзя удалить СТО, в которой открыт ваш кабинет");
    if (fd.get("confirmation") !== "Удали") throw new UserError("Введите слово «Удали» точно как указано");
    await confirmPlatformPassword(actor.userId, fd.get("administratorPassword"));
    await deletePlatformWorkshop(companyId);
  });
  if (!result?.ok) return result;
  revalidatePath(WORKSHOPS_PATH);
  redirect(WORKSHOPS_PATH);
}

export async function emergencyResetOfflineReserveAction(companyId: string, _: FormState, fd: FormData) {
  const actor = await requirePlatformAdmin();
  const result = await run(() => emergencyResetOfflineReserve(companyId, actor.userId, {
    token: fd.get("token"),
    reason: fd.get("reason"),
    confirmation: fd.get("confirmation"),
    stopped: fd.get("stopped"),
    administratorPassword: fd.get("administratorPassword"),
  }));
  if (result?.ok) {
    revalidatePath(WORKSHOPS_PATH);
    revalidatePath(`${WORKSHOPS_PATH}/${companyId}`);
    revalidatePath("/app/settings");
    revalidatePath("/app/offline-device");
  }
  return result;
}
