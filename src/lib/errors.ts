/** Ошибка, текст которой можно показать пользователю. */
export class UserError extends Error {}

export class NotFoundError extends UserError {
  constructor(what = "Запись") {
    super(`${what} не найдена`);
  }
}

export const OFFLINE_READ_ONLY_MESSAGE = "СТО в резервном режиме. Изменения на сервере временно приостановлены.";

export const OFFLINE_CONFLICT_MESSAGE = OFFLINE_READ_ONLY_MESSAGE + " - требуется синхронизация баз данных под Мастер-аккаунтом";

export function isOfflineReadOnlyError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("STO_OFFLINE_READ_ONLY");
}

export const ARH_MANAGED_APPOINTMENT = "Запись управляется АвтоРемХаб. Измените её в ARH.";

export function isArhManagedAppointmentError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("ARH reservation appointment is managed by integration");
}
