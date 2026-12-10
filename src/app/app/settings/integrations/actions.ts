"use server";

import { IntegrationProvider } from "@prisma/client";
import { fields, type FormState } from "@/lib/actions";
import { requireSession } from "@/lib/auth";
import { UserError } from "@/lib/errors";
import { guarded } from "@/lib/guard";
import { can } from "@/lib/permissions";
import { getIntegration, saveIntegration } from "@/lib/services/integrations";
import { checkRosskoConnection } from "@/lib/services/rossko";
import { checkEuroavtoConnection } from "@/lib/services/euroavto";
import { checkAutoeuroConnection } from "@/lib/services/autoeuro";

const PATH = "/app/settings/integrations";

export async function saveRosskoSettingsAction(_: FormState, formData: FormData): Promise<FormState> {
  return guarded("settings", "EDIT", PATH, async () => {
    const data = fields(formData);
    let key1 = data.key1?.trim() ?? "";
    let key2 = data.key2?.trim() ?? "";
    if (!key1 && !key2) throw new UserError("Введите хотя бы один новый ключ");
    if (!key1 || !key2) {
      const current = await getIntegration(IntegrationProvider.ROSSKO);
      key1 ||= current?.credentials.key1 ?? "";
      key2 ||= current?.credentials.key2 ?? "";
    }
    if (!key1 || !key2) throw new UserError("При первом подключении введите KEY1 и KEY2");
    await saveIntegration(IntegrationProvider.ROSSKO, { key1, key2 });
  });
}

export async function checkRosskoConnectionAction() {
  const session = await requireSession();
  if (!can(session.perms, "settings")) return { error: "Недостаточно прав" };
  try {
    const result = await checkRosskoConnection();
    return result.success ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return { error: error instanceof UserError ? error.message : "Не удалось проверить подключение Rossko" };
  }
}

export async function saveEuroavtoSettingsAction(
  prevState: FormState,
  formData: FormData
): Promise<FormState> {
  const login = formData.get("login") as string;
  const password = formData.get("password") as string;

  if (!login || !password) {
    return { error: "Логин и пароль обязательны" };
  }

  try {
    await saveIntegration(IntegrationProvider.EUROAVTO, { login, password });
    return { ok: 1 };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "Ошибка при сохранении ключей" };
  }
}

export async function checkEuroavtoConnectionAction() {
  try {
    const result = await checkEuroavtoConnection();
    if (result.success) {
      return { ok: true, message: result.message };
    }
    return { error: result.message };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "Ошибка при проверке подключения" };
  }
}

export async function saveAutoeuroSettingsAction(
  prevState: FormState,
  formData: FormData
): Promise<FormState> {
  const apiKey = formData.get("apiKey") as string;

  if (!apiKey) {
    return { error: "API-ключ обязателен" };
  }

  try {
    await saveIntegration(IntegrationProvider.AUTOEVRO, { apiKey });
    return { ok: 1 };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "Ошибка при сохранении ключа" };
  }
}

export async function checkAutoeuroConnectionAction() {
  try {
    const result = await checkAutoeuroConnection();
    if (result.success) {
      return { ok: true, message: result.message };
    }
    return { error: result.message };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "Ошибка при проверке подключения" };
  }
}
