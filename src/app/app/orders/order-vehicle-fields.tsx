"use client";

import { useState } from "react";
import { Field, Input, Select } from "@/components/ui";
import { vehicleTitle } from "@/lib/format";

type Vehicle = {
  id: string; make: string; model: string; year: number | null; vin: string | null; plate: string | null;
  lastMileage?: number;
};

export function OrderVehicleFields({ vehicles, initialId, mileage, required, disabled }: {
  vehicles: Vehicle[]; initialId?: string | null; mileage?: number | null; required?: boolean; disabled?: boolean;
}) {
  const [id, select] = useState(initialId ?? "");
  const [reading, setReading] = useState(mileage == null ? "" : String(mileage));
  const vehicle = vehicles.find((v) => v.id === id);

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,16rem)]">
        <Field label="Автомобиль">
          <Select name="vehicleId" value={id} disabled={disabled} required={required}
            onChange={(event) => { select(event.target.value); setReading(""); }}>
            <option value="">{required ? "Выберите автомобиль" : "Без автомобиля"}</option>
            {vehicles.map((v) => <option key={v.id} value={v.id}>{vehicleTitle(v)}</option>)}
          </Select>
        </Field>
        <Field label="Пробег, км">
          <Input name="mileage" type="number" min={0} value={reading} disabled={disabled}
            onChange={(event) => setReading(event.target.value)}
            placeholder={vehicle?.lastMileage == null ? undefined : String(vehicle.lastMileage)}
            aria-describedby="previous-order-mileage" />
        </Field>
      </div>
      {vehicle && (
        <dl className="grid grid-cols-2 gap-3 rounded-md bg-slate-50 p-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
          {[
            ["Марка", vehicle.make], ["Модель", vehicle.model], ["Год выпуска", vehicle.year],
            ["VIN", vehicle.vin], ["Госномер", vehicle.plate],
          ].map(([label, value]) => <div key={label}><dt className="text-slate-500">{label}</dt><dd>{value ?? "—"}</dd></div>)}
        </dl>
      )}
      <p id="previous-order-mileage" className="text-xs text-slate-600">
        Последний указанный пробег: {vehicle?.lastMileage == null ? "—" : `${vehicle.lastMileage.toLocaleString("ru-RU")} км`}
      </p>
    </div>
  );
}
