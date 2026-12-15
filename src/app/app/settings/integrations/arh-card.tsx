"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui";
import { issueArhCodeAction, revokeArhAction, checkArhAction } from "./arh-actions";

const labels: Record<string, string> = { unconnected: "Не подключено", pending: "Ожидает подтверждения", active: "Подключено", revoked: "Отключено" };

const syncLabels: Record<string, string> = { unknown: "Нет записи о локальной доставке отзыва", delivered: "Отзыв подтверждён вторым сервером", failed: "Ошибка доставки отзыва. Обратитесь к администратору.", pending: "Ожидает доставки отзыва" };

export function ArhCard({ state, editable, revocationSync }: { state: string; editable: boolean; revocationSync: string | null }) {
  const router = useRouter();
  const [pairing, setPairing] = useState<{code:string; expiresAt:string} | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [checkResult, setCheckResult] = useState<{reachable:boolean; checkedAt:string} | null>(null);
  async function check() {
    setBusy(true); setCheckResult(null); setMessage("");
    try { setCheckResult(await checkArhAction()); }
    catch { setMessage("Не удалось выполнить проверку связи"); }
    finally { setBusy(false); }
  }
  async function issue() {
    setBusy(true); setMessage(""); setPairing(null);
    try {
      const result = await issueArhCodeAction();
      if (result.pairing) setPairing(result.pairing);
      else setMessage(result.error ?? "Не удалось сформировать код");
    } catch { setMessage("Не удалось сформировать код"); }
    finally { setBusy(false); }
  }
  async function revoke() {
    setCheckResult(null);
    if (!window.confirm("Отключить интеграцию? Повторное подключение пока недоступно.")) return;
    setBusy(true); setMessage(""); setPairing(null);
    try {
      const result = await revokeArhAction();
      setMessage(result.ok ? "Доступ отключён локально. Состояние доставки указано в карточке." : result.error ?? "Ошибка");
      router.refresh();
    } catch { setMessage("Не удалось отключить интеграцию"); }
    finally { setBusy(false); }
  }
  return <Card title="AutoRemHub">
    <p className="mb-3 text-sm">Подключение организации к платформе ARH.</p>
    <p className="mb-3 text-sm">Статус: {labels[state] ?? "Неизвестно"}</p>
    {editable && state === "unconnected" && <>
      <p className="mb-2 text-sm">Введите одноразовый код в настройках организации ARH. Новый код отменяет предыдущий.</p>
      <button type="button" className="silver-primary rounded-lg px-3 py-2 text-sm" disabled={busy} onClick={issue}>Сформировать код подключения</button>
      {pairing && <div className="mt-3 space-y-2">
        <input aria-label="Одноразовый код" className="w-full rounded border p-2 font-mono" readOnly value={pairing.code} />
        <p className="text-sm">Действует до {new Date(pairing.expiresAt).toLocaleString("ru-RU")}</p>
        <button type="button" className="silver-control rounded-lg px-3 py-2 text-sm" onClick={async () => {
          if (Date.now() >= Date.parse(pairing.expiresAt)) { setPairing(null); setMessage("Срок действия кода истёк"); return; }
          try { await navigator.clipboard.writeText(pairing.code); setMessage("Код скопирован"); } catch { setMessage("Скопируйте код вручную"); }
        }}>Копировать код</button>
      </div>}
    </>}
    {editable && (state === "active" || state === "pending") && <button type="button" disabled={busy} onClick={revoke} className="rounded-lg border border-red-300 px-3 py-2 text-sm text-red-700">Отключить интеграцию</button>}
    {state === "revoked" && <p className="text-sm">Повторное подключение пока недоступно.</p>}
    <button type="button" disabled={busy} onClick={() => {setPairing(null); setCheckResult(null); router.refresh();}} className="ml-2 rounded-lg border px-3 py-2 text-sm">Обновить статус</button>
    {editable && state === "active" && <button type="button" disabled={busy} onClick={check} className="ml-2 rounded-lg border px-3 py-2 text-sm">Проверить связь</button>}
    {checkResult && <p role="status" className="mt-2 text-sm">{checkResult.reachable ? "Связь подтверждена" : "Связь не подтверждена"} · {new Date(checkResult.checkedAt).toLocaleString("ru-RU")}</p>}
    {revocationSync && <p className="mt-2 text-sm">{syncLabels[revocationSync]}</p>}
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </Card>;
}
