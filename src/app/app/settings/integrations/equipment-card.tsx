"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { configureEquipment } from "./equipment-actions";

type Device = { id: string; name: string; enabled: boolean; lastSeen: string | null; hasToken: boolean; standCheckedAt: string | null; standHealth: string | null };
export function EquipmentCard({ device, editable }: { device: Device | null; editable: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [refreshing, refreshStart] = useTransition();
  const [checked, setChecked] = useState(false);
  const [checkedAt, setCheckedAt] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => {
    if (checked && !refreshing) {
      setCheckedAt(new Date().toLocaleTimeString("ru-RU"));
      setChecked(false);
    }
  }, [checked, refreshing]);
  useEffect(() => {
    if (!device?.enabled) return;
    const timer = window.setInterval(() => router.refresh(), 15000);
    return () => window.clearInterval(timer);
  }, [device?.enabled, router]);
  const [error, setError] = useState("");
  const [token, setToken] = useState("");
  function act(operation: "create" | "enable" | "disable" | "rotate") {
    if (operation === "rotate" && device?.hasToken && !window.confirm("Заменить токен? Агент потребуется настроить заново.")) return;
    setError(""); if (operation === "rotate" || operation === "disable") { setToken(""); setCopyStatus(""); }
    start(async () => {
      try {
        const result = await configureEquipment(device?.id ?? null, operation);
        setError(result.error ?? ""); if (result.token) setToken(result.token);
      } catch { setError("Ошибка подключения"); }
    });
  }
  const [now, setNow] = useState(0);
  useEffect(() => { const tick = () => setNow(Date.now()); tick(); const timer = window.setInterval(tick, 5000); return () => window.clearInterval(timer); }, []);
  const online = !!(now && device?.enabled && device.lastSeen && now - Date.parse(device.lastSeen) < 90000);
  const ready = !!(online && device?.standHealth === "OK" && device.standCheckedAt && now - Date.parse(device.standCheckedAt) < 120000);
  const style = "rounded border px-3 py-2 text-sm disabled:opacity-50";
  return <div className="flex flex-col gap-3">
    <p className="text-sm text-slate-600">Отдельная служба Windows подключает стенд к кабинету. IP и токен стенда задаются на локальном ПК.</p>
    <section aria-label="Технические требования к оборудованию" className="rounded border border-blue-200 bg-blue-50 p-4 text-sm text-slate-800 space-y-2">
      <h4 className="font-semibold">Технические требования к оборудованию</h4>
      <p>Поддерживаемые стенды:</p>
      <ul className="list-disc pl-5">
        <li>ТехноВектор 6</li>
        <li>ТехноВектор 7 (кроме серии Optima)</li>
        <li>ТехноВектор 7 Truck</li>
      </ul>
      <p><strong>Дата приобретения:</strong> после ноября 2021 г.</p>
      <p><strong>Версия ПО стенда:</strong> 1.11.23.1 и выше.</p>
      <p>Перед настройкой подключения убедитесь, что оборудование соответствует указанным требованиям.</p>
    </section>
    {editable && <div className="rounded border p-4 space-y-3">
      <h4 className="font-medium">Подключение оборудования</h4>
      <p className="text-sm">Установите службу один раз на любом компьютере Windows в сети со стендом.</p>
      <div className="space-y-1 text-sm">
        <p>1. {device ? "Стенд зарегистрирован" : "Регистрация стенда"}</p>
        <p>2. {device?.hasToken ? "Токен агента сформирован" : "Получение токена агента"}</p>
        <p>3. {device?.enabled ? "Подключение разрешено" : "Разрешение подключения"}</p>
        <p>4. {device?.lastSeen ? "Агент подключался" : "Установка службы Windows"}</p>
      </div>
      {!device ? <button className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50" disabled={pending} onClick={() => act("create")}>Начать подключение ТехноВектора</button>
      : !device.hasToken ? <button className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50" disabled={pending} onClick={() => act("rotate")}>Получить токен агента</button>
      : !device.enabled ? <button className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50" disabled={pending} onClick={() => act("enable")}>Включить подключение и перейти к установке</button>
      : <a className="inline-block rounded bg-blue-600 px-4 py-2 text-white" href="https://github.com/alexandrtopilskiy-cloud/autoremhubsto/releases/download/equipment-agent/AutoRemHub-Equipment-Setup.exe">Скачать установщик / изменить настройки (.exe)</a>}
      {device?.enabled && device.hasToken && <p className="text-sm">Запустите установщик на компьютере в сети со стендом. Введите IP, порт и оба токена. Затем проверьте диагностику ниже.</p>}
      {pending && <p role="status" className="text-sm">Сохраняем настройки...</p>}
    </div>}
    <div role="status" className={ready ? "rounded border border-green-600 p-3 text-green-700" : "rounded border p-3 text-amber-700"}>
      <strong>{ready ? "Оборудование готово к работе" : !device?.enabled ? "Интеграция отключена" : !online ? "Нет связи с агентом" : "Ожидается успешная проверка стенда"}</strong>
      <p className="text-sm">{ready ? "Можно отправлять заявки из заказ-нарядов." : "Работа с заказ-нарядами не ограничена."}</p>
      {device?.enabled && !online && <p className="text-sm">Проверьте питание компьютера, сеть и токен агента. Для повторной настройки запустите установщик.</p>}
    </div>
    <p>Статус: {device ? device.enabled ? "Разрешено подключение" : "Отключено" : "Не настроено"}</p>
    <p className="text-sm">Последняя активность агента: {device?.lastSeen ? new Date(device.lastSeen).toLocaleString("ru-RU") : "Нет данных"}</p>
    {device && <div className="space-y-1 text-sm">
      <p>Связь со стендом: {device.standHealth === "OK" ? "Последняя проверка успешна" : device.standHealth === "UNAUTHORIZED" ? "Ошибка токена стенда" : device.standHealth === "REJECTED" ? "Стенд отклонил запрос" : device.standHealth === "TRANSPORT" ? "Ошибка связи" : "Нет данных"}</p>
      <p>Время проверки: {device.standCheckedAt ? new Date(device.standCheckedAt).toLocaleString("ru-RU") : "—"}</p>
      <button className={style} disabled={refreshing} onClick={() => {setChecked(true); refreshStart(() => router.refresh());}}>{refreshing ? "Обновляем данные..." : "Обновить диагностику"}</button>
      <p role="status" aria-live="polite">{refreshing ? "Получаем последние данные от сервера..." : checkedAt ? "Данные обновлены: " + checkedAt : ""}</p>
      {device.enabled && !device.lastSeen && <p className="text-amber-700">Агент ещё не подключался. Установите и запустите программу на любом компьютере Windows в сети со стендом. Данные обновляются автоматически каждые 15 секунд.</p>}
      {device.enabled && device.lastSeen && !device.standCheckedAt && <p>Агент подключился. Ожидаем первую проверку стенда.</p>}
    </div>}
    {editable && device && <div className="flex flex-wrap gap-2">
      {device.hasToken && <button className={style} disabled={pending} onClick={() => act("rotate")}>Заменить токен агента</button>}
      {device.enabled && <button className={style} disabled={pending} onClick={() => act("disable")}>Отключить интеграцию</button>}
    </div>}
    {token && <div className="rounded border p-3"><p>Скопируйте токен сейчас. Повторно он не отображается.</p><input className="w-full border p-2" readOnly value={token} onFocus={e => e.target.select()} /><button className={style} onClick={async () => {try {await navigator.clipboard.writeText(token); setCopyStatus("Токен скопирован");} catch {setCopyStatus("Выделите токен и скопируйте вручную");}}}>Копировать токен</button> <button className={style} onClick={() => {setToken("");setCopyStatus("");}}>Скрыть</button><p role="status">{copyStatus}</p></div>}
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
  </div>;
}
