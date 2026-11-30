"use client";

import { useState } from "react";
import { Field, Input, Select } from "@/components/ui";

export function OrderBookingFields({ workplaces, defaults = {}, disabled = false }: {
  workplaces: { id: string; name: string }[];
  defaults?: { start?: string; end?: string; workplaceId?: string };
  disabled?: boolean;
}) {
  const [start, setStart] = useState(defaults.start ?? "");
  const [end, setEnd] = useState(defaults.end ?? "");
  const [workplace, setWorkplace] = useState(defaults.workplaceId ?? "");

  return (
    <fieldset disabled={disabled} className="grid gap-3 lg:grid-cols-[1fr_1fr_1fr_auto] lg:items-end">
      <Field label="Дата и время обращения">
        <Input name="bookingStart" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} />
      </Field>
      <Field label="Планируемое окончание ремонта">
        <Input name="bookingEnd" type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} />
      </Field>
      <Field label="Пост">
        <Select name="workplaceId" value={workplace} onChange={(event) => setWorkplace(event.target.value)}>
          <option value="">Не выбран</option>
          {workplaces.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </Field>
      {!disabled && (start || end || workplace) && (
        <button type="button" className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
          onClick={() => { setStart(""); setEnd(""); setWorkplace(""); }}>Очистить запись</button>
      )}
    </fieldset>
  );
}
