"use client";

import { useRef, useState } from "react";
import { OrderBookingFields } from "./order-booking-fields";

export function OrderBookingRows({ workplaces, defaults, dayStart, dayEnd, initialRow = false }: {
  workplaces: { id: string; name: string }[];
  dayStart: number;
  dayEnd: number;
  initialRow?: boolean;
  defaults?: { start: string; end: string; workplaceId: string };
}) {
  const [rows, setRows] = useState<number[]>(initialRow ? [0] : []);
  const nextId = useRef(1);
  return <div className="space-y-3">
    {rows.map((id, index) => <div key={id} className="space-y-2 border-b border-slate-200 pb-3">
      {(!initialRow || rows.length > 1) && <div className="flex items-center justify-between gap-2 text-sm">
        <h3 className="font-medium">Запись {index + 1}</h3>
        <button type="button" className="text-slate-600 hover:underline"
          onClick={() => setRows(rows.filter((row) => row !== id))}>Убрать запись</button>
      </div>}
      <OrderBookingFields workplaces={workplaces} dayStart={dayStart} dayEnd={dayEnd} defaults={id === 0 ? defaults : undefined} />
    </div>)}
    <button type="button" className="text-sm font-medium text-blue-700 hover:underline" onClick={() => {
      const id = nextId.current++;
      setRows([...rows, id]);
    }}>Добавить запись</button>
  </div>;
}
