"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ActionForm, Submit } from "@/components/form";
import { Field, Input } from "@/components/ui";
import { vehicleTitle } from "@/lib/format";
import { VehicleFields } from "../clients/client-fields";
import { addOrderVehicleAction } from "./actions";

type Vehicle = {
  id: string; make: string; model: string; year: number | null; vin: string | null; plate: string | null;
  lastMileage?: number;
};

export type VehicleCreation = { clientId: string; catalog: Record<string, string[]>; colors: string[] };

const label = (v: Vehicle) => `${vehicleTitle(v)} · VIN ${v.vin || "—"}`;

function AddVehicleDialog({ creation, onClose, onAdd }: {
  creation: VehicleCreation; onClose: () => void; onAdd: (vehicle: Vehicle) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);

  return createPortal(
    <dialog ref={ref} aria-labelledby="order-new-car-title" onCancel={onClose}
      className="m-auto max-h-[85vh] w-[min(48rem,calc(100%-2rem))] overflow-auto rounded-xl border border-slate-300 bg-white p-5 text-slate-900 backdrop:bg-slate-900/40">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 id="order-new-car-title" className="text-lg font-semibold">Новый автомобиль клиента</h2>
        <button type="button" onClick={onClose} className="rounded px-2 py-1 text-sm hover:bg-slate-100">Закрыть</button>
      </div>
      <ActionForm inlineMessage className="space-y-4" action={async (_, fd) => {
        const { vehicle, state } = await addOrderVehicleAction(creation.clientId, fd);
        if (vehicle) onAdd(vehicle);
        return state;
      }}>
        <VehicleFields catalog={creation.catalog} colors={creation.colors} />
        <Submit>Добавить автомобиль</Submit>
      </ActionForm>
    </dialog>,
    document.body,
  );
}

export function OrderVehicleFields({ vehicles, initialId, mileage, disabled, locked, creation }: {
  vehicles: Vehicle[]; initialId?: string | null; mileage?: number | null;
  disabled?: boolean; locked?: boolean; creation?: VehicleCreation;
}) {
  const [id, select] = useState(initialId ?? (vehicles.length === 1 ? vehicles[0].id : ""));
  const [added, setAdded] = useState<Vehicle[]>([]);
  const [reading, setReading] = useState(mileage == null ? "" : String(mileage));
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = [...vehicles, ...added.filter((vehicle) => !vehicles.some((known) => known.id === vehicle.id))];
  const vehicle = choices.find((v) => v.id === id);
  const unavailable = disabled || locked || (!choices.length && !creation);

  const pick = (vehicleId: string) => {
    if (vehicleId !== id) setReading("");
    select(vehicleId);
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div className="space-y-3">
      <input type="hidden" name="vehicleId" value={id} />
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,16rem)]">
        <div className="relative min-w-0" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }} onKeyDown={(event) => {
          if (event.key === "Escape" && open) { setOpen(false); trigger.current?.focus(); }
        }}>
          <span className="mb-1 block text-sm text-slate-600">Автомобиль</span>
          <button ref={trigger} type="button" disabled={unavailable} aria-expanded={open} aria-label="Автомобиль"
            className="silver-control flex min-h-9 w-full items-center justify-between gap-2 rounded-lg border border-slate-300 px-2.5 py-1.5 text-left text-sm disabled:cursor-default"
            onClick={() => setOpen(!open)}>
            <span className="min-w-0 wrap-break-word">{vehicle ? label(vehicle) : "Выберите автомобиль"}</span>
            {!unavailable && <span aria-hidden>▾</span>}
          </button>
          {open && !unavailable && (
            <div className="silver-card absolute z-20 mt-1 w-full rounded-lg border border-slate-300 text-sm shadow-lg">
              <div className="max-h-52 overflow-y-auto">
                {choices.map((v) => <button key={v.id} type="button" aria-pressed={v.id === id}
                  className="block w-full px-3 py-2 text-left hover:bg-slate-100 aria-pressed:font-semibold"
                  onClick={() => pick(v.id)}>{label(v)}</button>)}
              </div>
              {creation && <button type="button" className="block w-full border-t border-slate-200 px-3 py-2 text-left text-blue-700 hover:bg-slate-100"
                onClick={() => { setOpen(false); setAdding(true); }}>Добавить автомобиль</button>}
            </div>
          )}
        </div>
        <Field label="Пробег, км">
          <Input name="mileage" type="number" min={0} value={reading} disabled={disabled}
            onChange={(event) => setReading(event.target.value)}
            placeholder={vehicle?.lastMileage == null ? undefined : String(vehicle.lastMileage)}
            aria-describedby="previous-order-mileage" />
        </Field>
      </div>
      <p id="previous-order-mileage" className="text-xs text-slate-600">
        Последний указанный пробег: {vehicle?.lastMileage == null ? "—" : `${vehicle.lastMileage.toLocaleString("ru-RU")} км`}
      </p>
      {adding && creation && <AddVehicleDialog creation={creation} onClose={() => {
        setAdding(false);
        trigger.current?.focus();
      }} onAdd={(v) => {
        setAdded((current) => [...current, v]);
        setAdding(false);
        pick(v.id);
      }} />}
    </div>
  );
}
