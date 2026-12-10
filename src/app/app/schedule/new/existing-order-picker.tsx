"use client";

import { useRef, useState, useTransition } from "react";
import { ActionForm, Submit } from "@/components/form";
import { Field, Input, Select } from "@/components/ui";
import { OrderBookingFields } from "../../orders/order-booking-fields";
import { bookExistingOrderAction, bookingOrdersAction } from "../actions";

type Choice = { id: string; label: string };
type Client = Choice & { vehicles: Choice[] };

export function ExistingOrderPicker({ clients, workplaces, slot, dayStart, dayEnd }: {
  clients: Client[]; workplaces: { id: string; name: string }[];
  dayStart: number; dayEnd: number;
  slot: { start: string; end: string; workplaceId: string };
}) {
  const [client, setClient] = useState<Client>();
  const [vehicle, setVehicle] = useState<Choice>();
  const [orderId, setOrderId] = useState("");
  const [options, setOptions] = useState<Awaited<ReturnType<typeof bookingOrdersAction>>>();
  const [pending, start] = useTransition();
  const request = useRef(0);
  const vehicles = clients.flatMap((owner) => owner.vehicles.map((car) => ({ ...car, owner })));
  const orders = options?.orders ?? [];
  const selectedOrder = orders.find((order) => order.id === orderId);
  function select(owner?: Client, car?: Choice) {
    setClient(owner);
    setVehicle(car);
    setOrderId("");
    setOptions(undefined);
    const id = ++request.current;
    if (owner && car) start(async () => {
      const result = await bookingOrdersAction(owner.id, car.id);
      if (request.current === id) setOptions(result);
    });
  }

  return <ActionForm action={bookExistingOrderAction} className="space-y-3">
    <input type="hidden" name="clientId" value={client?.id ?? ""} />
    <input type="hidden" name="vehicleId" value={vehicle?.id ?? ""} />
    <div className="grid gap-3 md:grid-cols-2">
      <SearchChoice key={`client:${client?.id}`} label="Клиент" value={client?.label} options={clients}
        onChoose={(id) => {
          const owner = clients.find((candidate) => candidate.id === id);
          select(owner, owner?.vehicles.length === 1 ? owner.vehicles[0] : undefined);
        }} />
      <SearchChoice key={`vehicle:${client?.id}:${vehicle?.id}`} label="ТС" value={vehicle?.label}
        options={client?.vehicles ?? vehicles} onChoose={(id) => {
          const car = vehicles.find((candidate) => candidate.id === id);
          if (car) select(car.owner, car);
          else select(client);
        }} />
    </div>
    {client && !vehicle && client.vehicles.length > 1 && <Field label="Автомобили клиента">
      <Select value="" onChange={(event) => select(client, client.vehicles.find((car) => car.id === event.target.value))}>
        <option value="">Выберите ТС</option>
        {client.vehicles.map((car) => <option key={car.id} value={car.id}>{car.label}</option>)}
      </Select>
    </Field>}
    <Field label="Заказ-наряд">
      <Select name="orderId" aria-label="Заказ-наряд" required value={orderId} onChange={(event) => setOrderId(event.target.value)} disabled={pending || !orders.length}>
        <option value="">{pending ? "Загрузка…" : vehicle && !orders.length ? "Нет подходящих ЗН" : "Выберите заказ-наряд"}</option>
        {orders.map((order) => <option key={order.id} value={order.id}>{order.label}</option>)}
      </Select>
    </Field>
    {options?.error && <p role="alert" className="text-sm text-red-700">{options.error}</p>}
    {Boolean(selectedOrder?.bookingCount) && <p className="text-sm text-slate-600">К этому ЗН будет добавлена ещё одна запись.</p>}
    <OrderBookingFields workplaces={workplaces} defaults={slot} dayStart={dayStart} dayEnd={dayEnd} />
    {orderId && <Submit>Записать выбранный заказ-наряд</Submit>}
  </ActionForm>;
}

function SearchChoice({ label, value, options, onChoose }: {
  label: string; value?: string; options: Choice[]; onChoose: (id: string) => void;
}) {
  const [query, setQuery] = useState(value ?? "");
  const [open, setOpen] = useState(false);
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = options.filter((item) => words.every((word) => item.label.toLowerCase().includes(word))).slice(0, 15);
  return <div onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <Field label={label}>
      <Input value={query} readOnly={Boolean(value)} onFocus={() => setOpen(true)} autoComplete="off"
        onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
          if (event.key === "Enter" && open) {
            event.preventDefault();
            if (matches.length === 1) { onChoose(matches[0].id); setOpen(false); }
          }
        }} />
    </Field>
    {value && <button type="button" className="mt-1 text-sm text-blue-700 hover:underline" onClick={() => onChoose("")}>Сбросить выбор · {label}</button>}
    {open && !value && <div role="group" aria-label={`Результаты · ${label}`} className="mt-1 max-h-48 overflow-auto rounded-md border border-slate-200 bg-white text-sm">
      {matches.map((item) => <button key={item.id} type="button" className="block w-full px-3 py-1 text-left hover:bg-blue-50"
        onClick={() => { onChoose(item.id); setQuery(item.label); setOpen(false); }}>{item.label}</button>)}
      {!matches.length && <p className="px-3 py-1 text-slate-500">Совпадений нет</p>}
    </div>}
  </div>;
}
