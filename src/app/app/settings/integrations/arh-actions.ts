"use server";

import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
import { isLocalRuntime } from "@/lib/local-runtime";
import { UserError } from "@/lib/errors";
import { issueArhPairingCode, revokeArhConnectionLocally } from "@/lib/services/arh-connection";
import { revalidatePath } from "next/cache";

async function authorize() {
  const s = await requireSession();
  assertCan(s.perms, "settings", "FULL");
  if (s.cloudReadOnly || isLocalRuntime()) throw new UserError("Настройка доступна только в облачном кабинете с правом изменения");
}

export async function issueArhCodeAction() {
  try {
    await authorize();
    if ((process.env.ARH_BOOTSTRAP_TOKEN || "").length < 43 || (process.env.ARH_PAIRING_SECRET || "").length < 43)
      throw new UserError("Интеграция не настроена на сервере. Обратитесь к администратору.");
    return { pairing: await issueArhPairingCode() };
  } catch (e) {
    return { error: e instanceof UserError ? e.message : "Не удалось сформировать код" };
  }
}

export async function revokeArhAction() {
  try {
    await authorize();
    await revokeArhConnectionLocally();
    revalidatePath("/app/settings/integrations");
    return { ok: true };
  } catch (e) {
    return { error: e instanceof UserError ? e.message : "Не удалось отключить интеграцию" };
  }
}
