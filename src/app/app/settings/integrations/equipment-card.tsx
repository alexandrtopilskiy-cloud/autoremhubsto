"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { configureEquipment } from "./equipment-actions";

type Device = { id: string; name: string; enabled: boolean; lastSeen: string | null; hasToken: boolean; standCheckedAt: string | null; standHealth: string | null };
export function EquipmentCard({ device, editable }: { device: Device | null; editable: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [token, setToken] = useState("");
  function act(operation: "create" | "enable" | "disable" | "rotate") {
    if (operation === "rotate" && device?.hasToken && !window.confirm("Заменить токен? Агент потребуется настроить заново.")) return;
    setError(""); setToken("");
    start(async () => {
      try {
        const result = await configureEquipment(device?.id ?? null, operation);
        setError(result.error ?? ""); setToken(result.token ?? "");
      } catch { setError("Ошибка подключения"); }
    });
  }
  const style = "rounded border px-3 py-2 text-sm disabled:opacity-50";
  return <div className="flex flex-col gap-3">
    <p className="text-sm text-slate-600">Отдельная служба Windows подключает стенд к кабинету. IP и токен стенда задаются на локальном ПК.</p>
    <p>Статус: {device ? device.enabled ? "Разрешено подключение" : "Отключено" : "Не настроено"}</p>
    <p className="text-sm">Последняя активность агента: {device?.lastSeen ? new Date(device.lastSeen).toLocaleString("ru-RU") : "Нет данных"}</p>
    {device && <div className="space-y-1 text-sm">
      <p>Связь со стендом: {device.standHealth === "OK" ? "Последняя проверка успешна" : device.standHealth === "UNAUTHORIZED" ? "Ошибка токена стенда" : device.standHealth === "REJECTED" ? "Стенд отклонил запрос" : device.standHealth === "TRANSPORT" ? "Ошибка связи" : "Нет данных"}</p>
      <p>Время проверки: {device.standCheckedAt ? new Date(device.standCheckedAt).toLocaleString("ru-RU") : "—"}</p>
      <button className={style} onClick={() => router.refresh()}>Обновить диагностику</button>
    </div>}
    {editable && <div className="flex flex-wrap gap-2">
      {!device ? <button className={style} disabled={pending} onClick={() => act("create")}>Зарегистрировать стенд</button> : <>
        <button className={style} disabled={pending} onClick={() => act("rotate")}>Сформировать токен агента</button>
        <button className={style} disabled={pending || (!device.enabled && !device.hasToken)} onClick={() => act(device.enabled ? "disable" : "enable")}>{device.enabled ? "Отключить" : "Включить"}</button>
      </>}
    </div>}
    {token && <div className="rounded border p-3"><p>Скопируйте токен сейчас. Повторно он не отображается.</p><input className="w-full border p-2" readOnly value={token} onFocus={e => e.target.select()} /><button className={style} onClick={() => setToken("")}>Скрыть</button></div>}
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
  </div>;
}
