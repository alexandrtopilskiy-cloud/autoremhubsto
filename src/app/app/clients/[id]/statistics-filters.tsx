"use client";

import { useListNav } from "@/components/busy";
import { Field, Input } from "@/components/ui";

export function ClientStatisticsFilters({ path, from, to, vehicles, selected }: {
  path: string; from: string; to: string; vehicles: { id: string; label: string }[]; selected: string[];
}) {
  const navigate = useListNav();

  return (
    <form action={path} className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
      event.preventDefault();
      const params = new URLSearchParams();
      for (const [key, value] of new FormData(event.currentTarget)) {
        if (typeof value === "string" && value) params.append(key, value);
      }
      navigate(`${path}?${params}`);
    }}>
      <input type="hidden" name="tab" value="statistics" />
      <Field label="Период с"><Input name="from" type="date" defaultValue={from} /></Field>
      <Field label="Период по"><Input name="to" type="date" defaultValue={to} /></Field>
      {vehicles.length > 0 && (
        <details className="relative rounded-md border border-slate-300 bg-white text-sm">
          <summary className="cursor-pointer px-3 py-2">Автомобили</summary>
          <div className="absolute left-0 z-10 mt-1 max-h-64 w-64 space-y-2 overflow-y-auto rounded-md border border-slate-200 bg-white p-3 shadow-lg">
            <p className="text-xs text-slate-500">Все автомобили, если ничего не выбрано</p>
            {vehicles.map((vehicle) => <label key={vehicle.id} className="flex items-start gap-2">
              <input type="checkbox" name="vehicle" value={vehicle.id} defaultChecked={selected.includes(vehicle.id)} className="mt-0.5 accent-blue-600" />
              <span>{vehicle.label}</span>
            </label>)}
          </div>
        </details>
      )}
      <button className="rounded-md bg-blue-600 px-3 py-2 text-sm text-white hover:bg-blue-700">Показать</button>
    </form>
  );
}
