"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Field, Input } from "@/components/ui";
import { OrderCustomerVehicle } from "../order-form-fields";
import { OrderVehicleFields } from "../order-vehicle-fields";
import { searchOrderCustomers, selectOrderCustomer } from "./customer-actions";

type Customer = NonNullable<Awaited<ReturnType<typeof selectOrderCustomer>>>;
type Results = Awaited<ReturnType<typeof searchOrderCustomers>>;

export function NewOrderCustomerFields({ initial }: { initial: Customer | null }) {
  const [customer, setCustomer] = useState(initial);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [results, setResults] = useState<{ query: string; rows: Results | null }>();
  const [selectionError, setSelectionError] = useState(false);

  useEffect(() => {
    const term = query.trim();
    if (!open || customer || !term) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const rows = await searchOrderCustomers(term).catch(() => null);
      if (!cancelled) setResults({ query: term, rows });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [customer, open, query]);

  async function choose(id: string) {
    setSelecting(true);
    setSelectionError(false);
    const selected = await selectOrderCustomer(id).catch(() => null);
    setSelecting(false);
    if (!selected) {
      setSelectionError(true);
      return;
    }
    setCustomer(selected);
    setQuery("");
    setOpen(false);
  }

  return <OrderCustomerVehicle customer={<>
      <input type="hidden" name="clientId" value={customer?.id ?? ""} />
      {customer ? (
        <div className="space-y-1 text-sm">
          <p className="font-medium">{customer.name}</p>
          <p className="text-slate-600">{customer.phone ?? "Телефон не указан"}</p>
          <button type="button" className="text-blue-700 hover:underline" onClick={() => {
            setCustomer(null);
            setResults(undefined);
          }}>Изменить клиента</button>
        </div>
      ) : <div onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}>
        <Field label="Поиск клиента">
          <Input value={query} readOnly={selecting} autoComplete="off"
            placeholder="Имя, телефон, госномер или VIN" onFocus={() => setOpen(true)}
            onChange={(event) => { setQuery(event.target.value); setSelectionError(false); setOpen(true); }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(false);
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (open && !selecting && results?.query === query.trim() && results.rows?.length === 1) void choose(results.rows[0].id);
            }} />
        </Field>
        {open && query.trim() && <div role="group" aria-label="Найденные клиенты" className="mt-1 max-h-56 overflow-auto rounded-md border border-slate-200 text-sm">
          {results?.query !== query.trim() ? <p className="px-3 py-2 text-slate-500">Поиск…</p>
            : !results.rows ? <p className="px-3 py-2 text-red-600">Поиск недоступен. Попробуйте ещё раз.</p>
              : results.rows.length === 0 ? <p className="px-3 py-2 text-slate-500">Клиенты не найдены</p>
                : results.rows.map((row) => <button key={row.id} type="button" disabled={selecting}
                  className="block w-full px-3 py-2 text-left hover:bg-blue-50" onClick={() => void choose(row.id)}>
                  <span className="font-medium">{row.name}</span>
                  <span className="ml-2 text-slate-600">{[row.phone, row.vehicles].filter(Boolean).join(" · ")}</span>
                </button>)}
        </div>}
        {selectionError && <p role="alert" className="mt-1 text-sm text-red-600">Не удалось загрузить клиента.</p>}
        <Link href="/app/clients" className="mt-2 inline-block text-sm text-blue-700 hover:underline">Добавить клиента в справочнике</Link>
      </div>}
  </>} vehicle={<>
      <OrderVehicleFields key={customer?.id ?? ""} required
        initialId={customer?.vehicles.length === 1 ? customer.vehicles[0].id : undefined}
        vehicles={customer?.vehicles ?? []} disabled={!customer?.vehicles.length} />
      {customer && !customer.vehicles.length &&
        <Link href={`/app/clients/${customer.id}?tab=cars&car=new`} className="mt-2 inline-block text-sm text-blue-700 hover:underline">
          Добавить автомобиль в карточке клиента
        </Link>}
  </>} />;
}
