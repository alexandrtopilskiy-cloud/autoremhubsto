"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Vehicle } from "@prisma/client";
import { Card, Input, td, th } from "@/components/ui";
import { formatDate, vehicleTitle } from "@/lib/format";

function engine(v: Vehicle) {
  return [v.engineCode, v.engineType, v.engineVolume && `${v.engineVolume} л`, v.power && `${v.power} л.с.`]
    .filter(Boolean).join(" · ");
}

const columns = [
  { key: "vehicle", title: "Автомобиль", value: (v: Vehicle) => vehicleTitle({ ...v, plate: null }) },
  { key: "plate", title: "Госномер", value: (v: Vehicle) => v.plate },
  { key: "vin", title: "VIN", value: (v: Vehicle) => v.vin },
  { key: "engine", title: "Двигатель", value: engine },
  { key: "note", title: "Примечание", value: (v: Vehicle) => v.note },
  { key: "code", title: "ID", value: (v: Vehicle) => v.code },
] as const;
type FilterKey = (typeof columns)[number]["key"];
const button = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50";

export function ClientVehicleList({ vehicles, href, initialId, canEdit, odometers }: {
  vehicles: Vehicle[]; href: string; initialId?: string; canEdit: boolean;
  odometers: Record<string, { mileage: number; acceptedAt: Date } | undefined>;
}) {
  const router = useRouter();
  const [filters, setFilters] = useState<Partial<Record<FilterKey, string>>>({});
  const [selectedId, setSelectedId] = useState(initialId);
  const rows = vehicles.filter((v) => columns.every(({ key, value }) => {
    const terms = (filters[key] ?? "").trim().toLocaleLowerCase("ru").split(/\s+/).filter(Boolean);
    const cell = value(v)?.toLocaleLowerCase("ru") ?? "";
    return terms.every((term) => cell.includes(term));
  }));
  const selected = rows.find((v) => v.id === selectedId);
  const recorded = selected ? odometers[selected.id] : undefined;
  const formHref = (id: string) => `${href}&car=${encodeURIComponent(id)}`;

  return (
    <div className="flex flex-col gap-3">
      {canEdit && <div><Link href={formHref("new")} scroll={false} className={button}>+ Добавить автомобиль</Link></div>}
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(15rem,22rem)]">
        <div className="overflow-x-auto rounded-md border border-slate-200">
          <table className="w-full min-w-[42rem] text-sm">
            <thead className="bg-slate-50">
              <tr>{columns.map(({ key, title }) => (
                <th key={key} scope="col" className={th}>
                  <span className="block">{title}</span>
                  <Input type="search" aria-label={`Фильтр: ${title}`} placeholder="Фильтр"
                    value={filters[key] ?? ""} className="mt-1 w-full min-w-20"
                    onChange={(event) => setFilters({ ...filters, [key]: event.target.value })} />
                </th>
              ))}</tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id} onClick={() => setSelectedId(v.id)} onDoubleClick={() => router.push(formHref(v.id), { scroll: false })}
                  className={`cursor-pointer border-b border-slate-100 last:border-0 ${selected?.id === v.id ? "bg-blue-50" : "hover:bg-slate-50"}`}>
                  {columns.map(({ key, value }) => (
                    <td key={key} className={`${td} ${key === "vin" ? "font-mono" : ""}`}>
                      {key === "vehicle"
                        ? <button type="button" aria-pressed={selected?.id === v.id} className="text-left text-blue-700 hover:underline">{value(v)}</button>
                        : value(v) || "—"}
                    </td>
                  ))}
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={columns.length} className={`${td} text-slate-500`}>
                {vehicles.length ? "По фильтрам ничего не найдено" : "Автомобилей пока нет"}
              </td></tr>}
            </tbody>
          </table>
        </div>
        <aside aria-label="Просмотр автомобиля">
          <Card title={selected ? vehicleTitle(selected) : "Просмотр автомобиля"}>
            {selected ? <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
                {[
                  ["Госномер", selected.plate], ["VIN", selected.vin], ["Год", selected.year],
                  ["Двигатель", engine(selected)], ["КПП", selected.transmission], ["Цвет", selected.color],
                  ["Последний пробег", recorded && `${recorded.mileage.toLocaleString("ru-RU")} км от ${formatDate(recorded.acceptedAt)}`],
                ].map(([label, value]) => (
                  <div key={label} className="contents"><dt className="text-slate-500">{label}</dt><dd className="break-words">{value || "—"}</dd></div>
                ))}
              </dl>
              <Link href={formHref(selected.id)} scroll={false} className={`${button} mt-4 inline-block`}>Открыть карточку автомобиля</Link>
            </> : <p className="text-sm text-slate-500">Выберите автомобиль в таблице.</p>}
          </Card>
        </aside>
      </div>
    </div>
  );
}

export function ClientVehicleDialog({ title, href, children }: { title: string; href: string; children: ReactNode }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  function close() {
    router.replace(href, { scroll: false });
  }
  return (
    <dialog ref={dialog} aria-label={title} onCancel={(event) => { event.preventDefault(); close(); }}
      className="m-auto max-h-[90dvh] w-[min(64rem,calc(100%-2rem))] overflow-auto rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/40">
      <div className="space-y-3 p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" className={button} onClick={close}>Закрыть</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
