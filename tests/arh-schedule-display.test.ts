import { test } from "vitest";
import assert from "node:assert/strict";
import { arhCalendarCaption, groupArhIntervals } from "../src/lib/services/arh-schedule-display";
const item = (ordinal: number, post: string, start: number, end: number, reservation = "r") => ({
  id: String(ordinal), ordinal, workplaceId: post, startAt: new Date(start * 60000), endAt: new Date(end * 60000),
  stage: "NEW", arhReservationId: reservation, amount: ordinal === 0 ? 123 : 0,
});
test("three contiguous operations on one post display as a single 45-minute entry", () => {
  const rows = [item(0,"p",0,15), item(1,"p",15,30), item(2,"p",30,45)];
  const grouped = groupArhIntervals(rows);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].endAt.getTime(), 45 * 60000);
  assert.equal(grouped[0].amount, 123);
  assert.equal(rows[0].endAt.getTime(), 15 * 60000);
});
test("different posts, gaps and unrelated reservations remain separate", () => {
  const grouped = groupArhIntervals([item(0,"p",0,15), item(1,"q",15,30), item(2,"q",45,60), item(3,"q",60,75,"other")]);
  assert.equal(grouped.length, 4);
});

test("calendar caption shows reservation status and the exact request number once", () => {
  assert.equal(arhCalendarCaption("NEW", "ZR-000056", "Зарезервированно АвтоРемХаб"), "Зарезервировано ZR-000056");
  assert.equal(arhCalendarCaption("NEW", null, "Зарезервированно АвтоРемХаб"), "Зарезервировано");
  assert.equal(arhCalendarCaption("NEW", "ARH", "Зарезервированно АвтоРемХаб"), "Зарезервировано");
  assert.equal(arhCalendarCaption("CONFIRMED", "ZR-000056", "Подтверждена"), "Подтверждена ZR-000056");
});
