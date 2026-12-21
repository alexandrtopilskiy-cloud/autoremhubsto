"use client";

import { useRef, useState, useTransition, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { rescheduleAppointmentAction } from "./actions";

type Times = { workplaceId: string; startAt: number; endAt: number };
type Drag = {
  id: string; mode: "move" | "start" | "end"; original: Times;
  pointerId: number; x: number; y: number; target: Times; moved: boolean; card: HTMLElement; copy: boolean;
};
const minute = 60_000;
const snap = 15 * minute;

export function CalendarDrag({ children, dayStart, dayEnd, pixelsPerMinute }: {
  children: ReactNode; dayStart: number; dayEnd: number; pixelsPerMinute: number;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [preview, setPreview] = useState<{ left: number; width: number; top: number; height: number; copy: boolean }>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const router = useRouter();

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (pending || event.button !== 0 || !event.isPrimary) return;
    const element = event.target as HTMLElement;
    const card = element.closest<HTMLElement>("[data-movable-appointment]");
    if (!card || card.dataset.arhManaged || !card.dataset.movableAppointment) return;
    const edge = element.closest<HTMLElement>("[data-resize]")?.dataset.resize;
    const original = {
      workplaceId: card.dataset.workplace ?? "",
      startAt: Number(card.dataset.start),
      endAt: Number(card.dataset.end),
    };
    suppressClick.current = false;
    drag.current = {
      id: card.dataset.movableAppointment, mode: edge === "start" || edge === "end" ? edge : "move",
      original, target: original, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false, card, copy: event.ctrlKey,
    };
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    const container = grid.current;
    if (!active || !container || active.pointerId !== event.pointerId) return;
    const dy = event.clientY - active.y;
    if (!active.moved && Math.hypot(event.clientX - active.x, dy) < 5) return;
    if (!active.moved) {
      active.moved = true;
      container.setPointerCapture(event.pointerId);
      suppressClick.current = true;
      setError(undefined);
    }
    const originalColumn = active.card.closest<HTMLElement>("[data-schedule-post]");
    const underPointer = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-schedule-post]");
    const column = active.mode === "move" && underPointer && container.contains(underPointer) ? underPointer : originalColumn;
    if (!column?.dataset.schedulePost) return;
    const delta = Math.round(dy / pixelsPerMinute / 15) * snap;
    const { startAt, endAt } = active.original;
    const newStart = active.mode === "end" || !delta ? startAt : active.mode === "start"
      ? Math.max(dayStart, Math.min(endAt - snap, startAt + delta))
      : Math.max(dayStart, Math.min(dayEnd - snap, startAt + delta));
    const newEnd = active.mode === "start" || !delta ? endAt : active.mode === "end"
      ? Math.min(dayEnd, Math.max(startAt + snap, endAt + delta))
      : endAt + newStart - startAt;
    active.copy = active.mode === "move" && (active.copy || event.ctrlKey);
    active.target = { workplaceId: column.dataset.schedulePost, startAt: newStart, endAt: newEnd };
    const rect = column.getBoundingClientRect();
    const base = container.getBoundingClientRect();
    setPreview({
      copy: active.copy,
      left: rect.left - base.left + 4, width: rect.width - 8,
      top: rect.top - base.top + (Math.max(newStart, dayStart) - dayStart) / minute * pixelsPerMinute,
      height: Math.max(12, (Math.min(newEnd, dayEnd) - Math.max(newStart, dayStart)) / minute * pixelsPerMinute),
    });
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancel = false) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    setPreview(undefined);
    if (!active.moved) return;
    if (grid.current?.hasPointerCapture(event.pointerId)) grid.current.releasePointerCapture(event.pointerId);
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    const { target, original } = active;
    if (cancel || active.card.dataset.arhManaged || target.workplaceId === original.workplaceId && target.startAt === original.startAt && target.endAt === original.endAt) return;
    const copy = active.mode === "move" && (active.copy || event.ctrlKey);
    if (copy && !active.card.dataset.canCopyAppointment) {
      setError("Копировать можно только запись заказ-наряда при наличии прав на создание записей.");
      return;
    }
    const serialize = (time: Times) => ({
      workplaceId: time.workplaceId, startAt: new Date(time.startAt).toISOString(), endAt: new Date(time.endAt).toISOString(),
    });
    start(async () => {
      try {
        const result = await rescheduleAppointmentAction(active.id, { ...serialize(target), previous: serialize(original) }, copy);
        if (result?.error) { setError(result.error); router.refresh(); }
      } catch {
        setError("Не удалось изменить запись. Обновите календарь и проверьте её состояние.");
        router.refresh();
      }
    });
  }

  function stopDraggedClick(event: MouseEvent) {
    if (!suppressClick.current) return;
    event.preventDefault();
    event.stopPropagation();
  }

  return <>
    {error && <p role="alert" className="mb-2 text-sm text-red-700">{error}</p>}
    {pending && <p role="status" className="mb-2 text-sm text-slate-600">Сохранение записи…</p>}
    <div className="overflow-x-auto">
      <div ref={grid} className="relative w-max min-w-full" onPointerDown={pointerDown} onPointerMove={pointerMove}
        onPointerUp={(event) => finish(event)} onPointerCancel={(event) => finish(event, true)}
        onPointerLeave={(event) => { if (!drag.current?.moved) finish(event, true); }}
        onDragStart={(event) => { if ((event.target as HTMLElement).closest("[data-movable-appointment], [data-arh-managed]")) event.preventDefault(); }}
        onClickCapture={stopDraggedClick}>
        {children}
        {preview && <div aria-hidden
          className={`pointer-events-none absolute z-20 rounded border-2 ${preview.copy ? "border-emerald-600 bg-emerald-100/80" : "border-blue-600 bg-blue-200/60"}`}
          style={{ left: preview.left, top: preview.top, width: preview.width, height: preview.height }}>
          {preview.copy && <span className="ml-1 text-xs font-medium text-emerald-900">+ Копия</span>}
        </div>}
      </div>
    </div>
  </>;
}
