"use client";

import { useState } from "react";
import { Field, Input, Select } from "@/components/ui";
import { addDays, minutesToTime } from "@/lib/time";

type BookingDefaults = { start?: string; end?: string; workplaceId?: string };

export function OrderBookingFields({ workplaces, dayStart, dayEnd, defaults = {}, appointmentId, disabled = false }: {
  workplaces: { id: string; name: string }[];
  dayStart: number;
  dayEnd: number;
  defaults?: BookingDefaults;
  appointmentId?: string;
  disabled?: boolean;
}) {
  const opening = Math.ceil(dayStart / 15) * 15;
  const times = Array.from({ length: Math.max(0, Math.floor((dayEnd - opening) / 15) + 1) },
    (_, index) => minutesToTime(opening + index * 15));
  const startTimes = times.filter((time) => time < minutesToTime(dayEnd));
  const [initialStartDate = "", initialStartTime = ""] = defaults.start?.split("T") ?? [];
  const [endDay = "", endClock = ""] = defaults.end?.split("T") ?? [];
  const midnight = dayEnd === 1440 && endClock === "00:00" && endDay > initialStartDate;
  const initialEndDate = midnight ? addDays(endDay, -1) : endDay;
  const initialEndTime = midnight ? "24:00" : endClock;
  const canPrefillEnd = times.includes(initialEndTime) &&
    (initialEndDate > initialStartDate || (initialEndDate === initialStartDate && initialEndTime > initialStartTime));
  const [startDate, setStartDate] = useState(initialStartDate);
  const [endDate, setEndDate] = useState(initialEndDate);
  const [startTime, setStartTime] = useState(appointmentId || startTimes.includes(initialStartTime) ? initialStartTime : "");
  const [endTime, setEndTime] = useState(appointmentId || canPrefillEnd ? initialEndTime : "");
  const [workplace, setWorkplace] = useState(defaults.workplaceId ?? "");
  const endTimes = times.filter((time) => endDate !== startDate || time > startTime);
  const changed = appointmentId
    ? startDate !== initialStartDate || startTime !== initialStartTime ||
      endDate !== initialEndDate || endTime !== initialEndTime || workplace !== defaults.workplaceId
    : Boolean(startDate || startTime || endDate || endTime || workplace);

  function suggestEnd(time: string) {
    if (!time) return "";
    const [hour, minute] = time.split(":").map(Number);
    const target = minutesToTime(hour * 60 + minute + 60);
    return times.filter((end) => end > time && end <= target).at(-1) ?? "";
  }

  return (
    <fieldset disabled={disabled} className="grid gap-3 lg:grid-cols-[1fr_1fr_1fr_auto] lg:items-end">
      {!disabled && changed && <>
        <input type="hidden" name="appointmentId" value={appointmentId ?? ""} />
        <input type="hidden" name="bookingStart" value={startDate || startTime ? `${startDate}T${startTime}` : ""} />
        <input type="hidden" name="bookingEnd" value={endDate || endTime ? `${endDate}T${endTime}` : ""} />
        <input type="hidden" name="workplaceId" value={workplace} />
      </>}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
        <Field label="Дата начала ремонта">
          <Input type="date" value={startDate} onChange={(event) => {
            const date = event.target.value;
            setStartDate(date);
            setEndDate(date);
            setEndTime(suggestEnd(startTime));
          }} />
        </Field>
        <Field label="Время начала">
          <Select value={startTime} onChange={(event) => {
            const time = event.target.value;
            setStartTime(time);
            setEndDate(startDate);
            setEndTime(suggestEnd(time));
          }}>
            <option value="">—</option>
            {startTime && !startTimes.includes(startTime) && <option value={startTime} disabled>{startTime}</option>}
            {startTimes.map((time) => <option key={time} value={time}>{time}</option>)}
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
        <Field label="Дата окончания ремонта">
          <Input type="date" min={startDate || undefined} value={endDate} onChange={(event) => {
            const date = event.target.value;
            setEndDate(date);
            if (date === startDate && endTime <= startTime) setEndTime("");
          }} />
        </Field>
        <Field label="Время окончания">
          <Select value={endTime} onChange={(event) => setEndTime(event.target.value)}>
            <option value="">—</option>
            {endTime && !endTimes.includes(endTime) && <option value={endTime} disabled>{endTime}</option>}
            {endTimes.map((time) => <option key={time} value={time}>{time}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Пост">
        <Select value={workplace} onChange={(event) => setWorkplace(event.target.value)}>
          <option value="">Не выбран</option>
          {workplaces.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </Field>
      {!disabled && (startDate || startTime || endDate || endTime || workplace) && (
        <button type="button" className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
          onClick={(event) => {
            event.currentTarget.dispatchEvent(new Event("change", { bubbles: true }));
            setStartDate(""); setStartTime(""); setEndDate(""); setEndTime(""); setWorkplace("");
          }}>Очистить запись</button>
      )}
    </fieldset>
  );
}
