import Link from "next/link";
import { Card, PageTitle } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { vehicleTitle } from "@/lib/format";
import { APPOINTMENT_STAGES, arhHoldStage, arhReadyStage, displayedAppointmentStage, dayLoad, listScheduleAppointments, listWorkplaces, workplaceLoad } from "@/lib/services/appointments";
import { getCompany } from "@/lib/services/settings";
import {
  addDays,
  addMonths,
  dateLabel,
  isDateStr,
  localTime,
  localToUtc,
  minutesToTime,
  monthLabel,
  monthWeeks,
  todayLocal,
  weekdayLabel,
  weekStart,
} from "@/lib/time";
import { ScheduleTabs } from "./tabs";
import { LiveForm } from "@/components/busy";
import { can } from "@/lib/permissions";
import { CalendarDrag } from "./calendar-drag";
import { arhCalendarCaption } from "@/lib/services/arh-schedule-display";

const SLOT = 30; // минут в строке сетки
const ROW_PX = 60; // two readable lines even for a 15-minute reserve

type Appt = Awaited<ReturnType<typeof listScheduleAppointments>>[number];

const who = (a: Appt) => a.arhClient ?? a.client?.name ?? a.contactName ?? a.contactPhone ?? "Без клиента";
const reservationCaption = (a: Appt) => arhCalendarCaption(a.stage, a.reason, displayedAppointmentStage(a).label);
const reservationTitle = (a: Appt) => `${who(a)} · ${reservationCaption(a)} · Управление записью только в ARH`;
const SHOWN = 3; // записей в клетке месяца, остальные — «ещё N»

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ date?: string; view?: string; wp?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const company = await getCompany(s.companyId);
  const tz = company.utcOffset;
  const date = isDateStr(sp.date) ? sp.date : todayLocal(tz);
  const view = sp.view === "week" || sp.view === "month" ? sp.view : "day";
  const week = view === "week";
  const weeks = view === "month" ? monthWeeks(date) : [];
  const from = view === "month" ? weeks[0][0] : week ? weekStart(date) : date;
  const days = view === "month" ? weeks.length * 7 : week ? 7 : 1;
  const allPlaces = await listWorkplaces(s.companyId);
  // в месяце можно смотреть один пост
  const wp = view === "month" ? allPlaces.find((w) => w.id === sp.wp) : undefined;
  const workplaces = wp ? [wp] : allPlaces;
  const appts = await listScheduleAppointments(s.companyId, localToUtc(from, "00:00", tz), localToUtc(addDays(from, days), "00:00", tz), {
    workplaceId: wp?.id,
  });
  const workMinutes = company.dayEnd - company.dayStart;
  const inDay = (a: Appt, d: string) =>
    a.startAt < localToUtc(addDays(d, 1), "00:00", tz) && a.endAt > localToUtc(d, "00:00", tz);
  const workday = (d: string) => ({
    start: localToUtc(d, minutesToTime(company.dayStart), tz),
    end: localToUtc(d, minutesToTime(company.dayEnd), tz),
  });
  const shift = (n: number) => (view === "month" ? addMonths(date, n) : addDays(date, n * (week ? 7 : 1)));
  const nav = (d: string) => `/app/schedule?date=${d}${view !== "day" ? `&view=${view}` : ""}${wp ? `&wp=${wp.id}` : ""}`;
  const today = todayLocal(tz);

  return (
    <div className="flex flex-col gap-4">
      <PageTitle create={`/app/schedule/new?date=${date}`} createLabel="Новая запись">
        Запись на сервис
      </PageTitle>
      <div className="flex flex-wrap items-center gap-3">
        <ScheduleTabs active={view} date={date} />
        <div className="flex items-center gap-1 text-sm">
          <Link href={nav(shift(-1))} className="rounded border border-slate-300 bg-white px-2 py-1">
            ←
          </Link>
          <Link href={nav(today)} className="rounded border border-slate-300 bg-white px-2 py-1">
            Сегодня
          </Link>
          <Link href={nav(shift(1))} className="rounded border border-slate-300 bg-white px-2 py-1">
            →
          </Link>
          <span className="ml-2 font-medium">
            {view === "month" ? monthLabel(date) : week ? `${dateLabel(from)} — ${dateLabel(addDays(from, 6))}` : dateLabel(date)}
          </span>
        </div>
        <div className="ml-auto flex flex-wrap gap-1 text-xs">
          {[...APPOINTMENT_STAGES, { ...arhHoldStage, value: 'ARH_HELD' }, { ...arhReadyStage, value: 'ARH_READY' }].map((x) => (
            <span key={x.value} className={`rounded border px-1.5 py-0.5 ${x.color}`}>
              {x.label}
            </span>
          ))}
        </div>
      </div>

      {workplaces.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">
            Постов пока нет. Добавьте их в <Link className="text-blue-600" href="/app/settings">настройках</Link>.
          </p>
        </Card>
      ) : view === "month" ? (
        <Card>
          {allPlaces.length > 1 && (
            <LiveForm className="mb-3 flex items-center gap-2 text-sm">
              <input type="hidden" name="view" value="month" />
              <input type="hidden" name="date" value={date} />
              <select name="wp" defaultValue={wp?.id ?? ""} aria-label="Пост" className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5">
                <option value="">Все посты</option>
                {allPlaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <button className="rounded-md border border-slate-300 bg-white px-3 py-1.5 hover:bg-slate-50">Показать</button>
            </LiveForm>
          )}
          <div className="overflow-x-auto">
            <div className="grid min-w-[720px] grid-cols-7 border-t border-l text-xs">
              {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((d) => (
                <div key={d} className="border-r border-b bg-slate-50 p-1.5 font-medium text-slate-500">
                  {d}
                </div>
              ))}
              {weeks.flat().map((d) => {
                const list = appts.filter((a) => inDay(a, d));
                const load = dayLoad(appts, workplaces.map((w) => w.id), workday(d), workMinutes);
                const other = d.slice(0, 7) !== date.slice(0, 7);
                return (
                  <div key={d} className={`min-h-28 border-r border-b p-1 ${other ? "bg-slate-50 text-slate-400" : ""}`} data-date={d}>
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <Link
                        href={`/app/schedule?date=${d}`}
                        className={`rounded px-1 font-medium hover:text-blue-600 ${d === today ? "bg-blue-600 text-white hover:text-white" : ""}`}
                      >
                        {Number(d.slice(8))}
                      </Link>
                      {list.length > 0 && (
                        <span className={load > 85 ? "text-red-600" : "text-slate-500"} title="Загрузка постов">
                          {load}%
                        </span>
                      )}
                    </div>
                    {list.length > 0 && (
                      <div className="mb-1 h-1 rounded bg-slate-100">
                        <div className={`h-1 rounded ${load > 85 ? "bg-red-500" : "bg-blue-500"}`} style={{ width: `${Math.min(100, load)}%` }} />
                      </div>
                    )}
                    <div className="flex flex-col gap-0.5">
                      {list.slice(0, SHOWN).map((a) => (
                        <Link key={a.id} href={`/app/schedule/${a.id}`} draggable={a.arhReservationId ? false : undefined} title={a.arhReservationId ? reservationTitle(a) : undefined} className={`block truncate rounded border px-1 py-0.5 ${displayedAppointmentStage(a).color}`}>
                          {localTime(a.arhReservationId && a.startAt < workday(d).start ? workday(d).start : a.startAt, tz)} {who(a)}
                          {a.arhReservationId && <span className="block truncate">{reservationCaption(a)}</span>}
                        </Link>
                      ))}
                      {list.length > SHOWN && (
                        <Link href={`/app/schedule?date=${d}`} className="px-1 text-blue-600 hover:underline">
                          ещё {list.length - SHOWN}
                        </Link>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Card>
      ) : week ? (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full table-fixed border-collapse text-xs">
              <thead>
                <tr>
                  <th className="w-32 border-b p-2 text-left text-slate-500">Пост</th>
                  {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((d) => (
                    <th key={d} className="border-b p-2 text-left font-medium">
                      <Link href={`/app/schedule?date=${d}`} className="hover:text-blue-600">
                        {weekdayLabel(d)} {d.slice(8)}.{d.slice(5, 7)}
                      </Link>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {workplaces.map((w) => (
                  <tr key={w.id} className="align-top">
                    <td className="border-b p-2 font-medium">{w.name}</td>
                    {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((d) => {
                      const list = appts.filter((a) => a.workplaceId === w.id && inDay(a, d));
                      return (
                        <td key={d} className="border-b border-l p-1">
                          <div className="flex flex-col gap-1">
                            {list.map((a) => (
                              <Link key={a.id} href={`/app/schedule/${a.id}`} draggable={a.arhReservationId ? false : undefined} title={a.arhReservationId ? reservationTitle(a) : undefined} className={`block truncate rounded border px-1 py-0.5 ${displayedAppointmentStage(a).color}`}>
                                {localTime(a.arhReservationId && a.startAt < workday(d).start ? workday(d).start : a.startAt, tz)} {who(a)}
                                {a.arhReservationId && <span className="block truncate">{reservationCaption(a)}</span>}
                              </Link>
                            ))}
                            <span className="text-slate-400">загрузка {workplaceLoad(appts, w.id, workday(d), workMinutes)}%</span>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <Card>
          {!s.cloudReadOnly && can(s.perms, "schedule", "EDIT") && can(s.perms, "schedule", "CREATE") && can(s.perms, "orders", "EDIT") &&
            <p className="mb-2 text-sm text-slate-600">Зажмите Ctrl при перетаскивании, чтобы скопировать запись ЗН на свободный слот.</p>}
          <CalendarDrag dayStart={workday(date).start.valueOf()} dayEnd={workday(date).end.valueOf()} pixelsPerMinute={ROW_PX / SLOT}>
            <div className="grid min-w-[640px]" style={{ gridTemplateColumns: `56px repeat(${workplaces.length}, minmax(190px, 1fr))` }}>
              <div />
              {workplaces.map((w) => (
                <div key={w.id} className="border-b p-2 text-sm font-medium">
                  {w.name}
                </div>
              ))}
              <div className="relative">
                {Array.from({ length: Math.ceil(workMinutes / SLOT) }, (_, i) => (
                  <div key={i} className="pr-1 text-right text-xs text-slate-400" style={{ height: ROW_PX }}>
                    {minutesToTime(company.dayStart + i * SLOT)}
                  </div>
                ))}
              </div>
              {workplaces.map((w) => (
                <div key={w.id} data-schedule-post={w.id} className="relative border-l" style={{ height: Math.ceil(workMinutes / SLOT) * ROW_PX }}>
                  {Array.from({ length: Math.ceil(workMinutes / SLOT) }, (_, i) => {
                    const start = company.dayStart + i * SLOT;
                    const end = Math.min(start + 60, company.dayEnd);
                    const slot = new URLSearchParams({ date, workplaceId: w.id, start: minutesToTime(start), end: minutesToTime(end % 1440) });
                    if (end === 1440) slot.set("endDate", addDays(date, 1));
                    return (
                      <Link
                        key={i}
                        href={`/app/schedule/new?${slot}`}
                        className="block border-b border-dashed border-slate-100 hover:bg-blue-50"
                        style={{ height: ROW_PX }}
                        title={`Записать на ${minutesToTime(start)}`}
                      />
                    );
                  })}
                  {appts
                    .filter((a) => a.workplaceId === w.id && a.stage !== "CANCELLED")
                    .map((a) => {
                      const day = workday(date);
                      const top = Math.max(0, (a.startAt.valueOf() - day.start.valueOf()) / 60_000);
                      const bottom = Math.min(workMinutes, (a.endAt.valueOf() - day.start.valueOf()) / 60_000);
                      if (bottom <= 0 || top >= workMinutes) return null;
                      const editable = !a.arhReservationId && !s.cloudReadOnly && can(s.perms, "schedule", "EDIT") && a.stage !== "DONE" &&
                        (!a.order || a.order.status !== "POSTED" && can(s.perms, "orders", "EDIT"));
                      return (
                        <Link
                          key={a.id}
                          href={`/app/schedule/${a.id}`}
                          data-arh-managed={a.arhReservationId ? "true" : undefined}
                          data-movable-appointment={editable ? a.id : undefined}
                          data-can-copy-appointment={editable && a.order && can(s.perms, "schedule", "CREATE") ? "true" : undefined}
                          data-workplace={a.workplaceId} data-start={a.startAt.valueOf()} data-end={a.endAt.valueOf()}
                          draggable={false}
                          title={a.arhReservationId ? reservationTitle(a) : undefined}
                          className={`absolute inset-x-1 overflow-hidden rounded border-l-4 px-1.5 py-0.5 text-xs shadow-sm ${a.arhReservationId ? "leading-3" : ""} ${displayedAppointmentStage(a).color} ${editable ? "touch-none cursor-grab select-none active:cursor-grabbing" : ""}`}
                          style={{ top: (top / SLOT) * ROW_PX + 1, height: Math.max(18, ((bottom - top) / SLOT) * ROW_PX - 2) }}
                        >
                          {editable && a.startAt >= day.start && <span aria-hidden data-resize="start" title="Изменить время начала"
                            className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize hover:bg-black/15" />}
                          {editable && a.endAt <= day.end && <span aria-hidden data-resize="end" title="Изменить время окончания"
                            className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize hover:bg-black/15" />}
                          {a.arhReservationId ? <>
                            <span className="block truncate"><b>{localTime(new Date(Math.max(a.startAt.valueOf(), day.start.valueOf())), tz)}–{localTime(new Date(Math.min(a.endAt.valueOf(), day.end.valueOf())), tz)}</b>{" "}{who(a)}</span>
                            <span className="block truncate text-[11px]">{reservationCaption(a)}</span>
                          </> : <>
                            <b>{localTime(a.startAt, tz)}–{localTime(a.endAt, tz)}</b>{" "}{who(a)}
                            {a.vehicle && <span className="block truncate">{vehicleTitle(a.vehicle)}</span>}
                            {a.reason && <span className="block truncate opacity-80">{a.reason}</span>}
                          </>}
                        </Link>
                      );
                    })}
                </div>
              ))}
              <div className="pt-2 text-right text-xs text-slate-500">Загрузка</div>
              {workplaces.map((w) => {
                const load = workplaceLoad(appts, w.id, workday(date), workMinutes);
                return (
                  <div key={w.id} className="border-l px-2 pt-2">
                    <div className="h-2 rounded bg-slate-100">
                      <div className={`h-2 rounded ${load > 85 ? "bg-red-500" : "bg-blue-500"}`} style={{ width: `${Math.min(100, load)}%` }} />
                    </div>
                    <span className="text-xs text-slate-600">{load}%</span>
                  </div>
                );
              })}
            </div>
          </CalendarDrag>
        </Card>
      )}
    </div>
  );
}
