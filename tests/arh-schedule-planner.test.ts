import assert from "node:assert/strict";
import { it } from "vitest";
import {
  companyWorkWindows, freeWorkIntervals, planArhRoutes, PlanningError,
  type Interval, type PlanningOperation, type PlanningPost,
} from "@/lib/services/arh-schedule-planner";

const minute = 60_000;
const utc = (value: string) => Date.parse(value);
const horizon = { start: utc("2026-12-17T06:00:00Z"), end: utc("2026-12-17T15:00:00Z") };
const at = (m: number) => horizon.start + m * minute;
const interval = (start: number, end: number): Interval => ({ start: at(start), end: at(end) });
const op = (id: string, group: string | null, durationMinutes: number | null, dependsOn: string[] = []): PlanningOperation =>
  ({ id, workGroupId: group, durationMinutes, dependsOn });
const post = (id: string, group: string, busy: Interval[] = [], extra: Partial<PlanningPost> = {}): PlanningPost =>
  ({ id, position: 0, active: true, workGroupIds: [group], working: [horizon], busy, ...extra });
const plan = (operations: PlanningOperation[], posts: PlanningPost[], limit = 1) =>
  planArhRoutes({ horizon, utcOffset: 180, operations, posts, limit });
const hasCode = (code: string) => (error: unknown) => error instanceof PlanningError && error.code === code;

it("строит рабочие окна по локальной дате СТО, включая границы запроса и полуночь", () => {
  const query = { start: utc("2026-12-17T08:30:00Z"), end: utc("2026-12-19T07:00:00Z") };
  assert.deepEqual(companyWorkWindows(query, 180, 9 * 60, 18 * 60), [
    { start: query.start, end: utc("2026-12-17T15:00:00Z") },
    { start: utc("2026-12-18T06:00:00Z"), end: utc("2026-12-18T15:00:00Z") },
    { start: utc("2026-12-19T06:00:00Z"), end: query.end },
  ]);
  assert.deepEqual(companyWorkWindows({ start: at(0), end: at(1440) }, 180, 0, 1440), [
    { start: at(0), end: utc("2026-12-17T21:00:00Z") },
    { start: utc("2026-12-17T21:00:00Z"), end: at(1440) },
  ]);
});

it("вычитает объединение занятости, обрезает границы и не теряет блок через два рабочих окна", () => {
  const windows = [interval(0, 120), interval(180, 300), interval(320, 400), interval(390, 540)];
  const busy = [interval(-30, 30), interval(60, 90), interval(80, 200), interval(220, 240), interval(240, 260), interval(480, 600)];
  const original = JSON.stringify({ windows, busy });
  assert.deepEqual(freeWorkIntervals(horizon, windows, busy), [
    interval(30, 60), interval(200, 220), interval(260, 300), interval(320, 480),
  ]);
  assert.equal(JSON.stringify({ windows, busy }), original);
  assert.deepEqual(freeWorkIntervals(horizon, [horizon], [interval(0, 540)]), []);
  assert.deepEqual(freeWorkIntervals(horizon, [interval(0, 90)], [interval(90, 100)]), [interval(0, 90)]);
});

it("выбирает самый ранний подходящий активный пост и стабильно разрешает равенство", () => {
  const routes = plan([op("line", "repair", 31)], [
    post("inactive", "repair", [], { active: false, position: -1 }),
    post("wrong", "paint", [], { position: -1 }),
    post("late", "repair", [interval(0, 45)], { position: 0 }),
    post("b", "repair", [], { position: 1 }),
    post("a", "repair", [], { position: 1 }),
  ], 2);
  assert.deepEqual(routes.map(route => route.segments[0]), [
    { operationId: "line", workplaceId: "a", start: at(0), end: at(45), durationMinutes: 31, reservedMinutes: 45 },
    { operationId: "line", workplaceId: "a", start: at(15), end: at(60), durationMinutes: 31, reservedMinutes: 45 },
  ]);
});

it("соблюдает технологические зависимости и никогда не занимает два поста одновременно", () => {
  const routes = plan([op("finish", "paint", 30, ["prepare"]), op("prepare", "repair", 45), op("inspect", "repair", 15)], [
    post("paint-1", "paint", [interval(0, 90)]),
    post("repair-1", "repair", [interval(0, 15), interval(60, 90)]),
    post("unused", "other"),
  ]);
  assert.deepEqual(routes[0].segments.map(({ operationId, workplaceId, start, end }) => ({ operationId, workplaceId, start, end })), [
    { operationId: "prepare", workplaceId: "repair-1", ...interval(15, 60) },
    { operationId: "finish", workplaceId: "paint-1", ...interval(90, 120) },
    { operationId: "inspect", workplaceId: "repair-1", ...interval(120, 135) },
  ]);
});

it("не расщепляет работу через обед или ночь; допускает ожидание между операциями", () => {
  const extended = { start: at(0), end: at(1800) };
  const working = [interval(0, 60), interval(90, 120), interval(1440, 1500)];
  const routes = planArhRoutes({
    horizon: extended, utcOffset: 180, limit: 1,
    operations: [op("first", "a", 45), op("next", "b", 45, ["first"])],
    posts: [post("a", "a", [], { working }), post("b", "b", [], { working })],
  });
  assert.deepEqual(routes[0].segments.map(segment => ({ start: segment.start, end: segment.end })), [
    interval(0, 45), interval(1440, 1485),
  ]);
  assert.deepEqual(plan([op("long", "a", 75)], [post("a", "a", [], { working: [interval(0, 60), interval(90, 150)] })]), []);
});

it("округляет границы вверх до местной сетки 15 минут, не занимая время до освобождения", () => {
  const query = { start: at(1) + 1, end: at(135) };
  const [route] = planArhRoutes({
    horizon: query, utcOffset: 182, limit: 1,
    operations: [op("x", "a", 16)],
    posts: [post("x", "a", [interval(0, 14)])],
  });
  assert.equal(route.start, at(28));
  assert.equal(route.end, at(58));
});

it("не возвращает частичные маршруты и не принимает отсутствие соответствия или длительности за свободный слот", () => {
  assert.deepEqual(plan([op("one", "a", 30), op("two", "b", 60, ["one"])], [
    post("a", "a"), post("b", "b", [horizon]),
  ]), []);
  assert.throws(() => plan([op("x", null, 30)], [post("a", "a")]), hasCode("MISSING_MAPPING"));
  assert.throws(() => plan([op("x", "a", null)], [post("a", "a")]), hasCode("MISSING_DURATION"));
  assert.throws(() => plan([op("x", "a", 0)], [post("a", "a")]), hasCode("MISSING_DURATION"));
  assert.throws(() => plan([op("x", "a", 30)], [post("a", "a", [], { active: false })]), hasCode("NO_CAPABLE_POST"));
  assert.throws(() => plan([op("x", "a", 30)], [post("b", "b")]), hasCode("NO_CAPABLE_POST"));
});

it("отклоняет циклы, неизвестные и повторяющиеся зависимости, дублирующиеся идентификаторы", () => {
  const posts = [post("a", "a")];
  assert.throws(() => plan([op("a", "a", 30, ["b"]), op("b", "a", 30, ["a"])], posts), hasCode("INVALID_DEPENDENCIES"));
  assert.throws(() => plan([op("a", "a", 30, ["missing"])], posts), hasCode("INVALID_DEPENDENCIES"));
  assert.throws(() => plan([op("a", "a", 30, ["a"])], posts), hasCode("INVALID_DEPENDENCIES"));
  assert.throws(() => plan([op("a", "a", 30), op("b", "a", 30, ["a", "a"])], posts), hasCode("INVALID_DEPENDENCIES"));
  assert.throws(() => plan([op("a", "a", 30), op("a", "a", 30)], posts), hasCode("INVALID_INPUT"));
  assert.throws(() => plan([op("a", "a", 30)], [...posts, ...posts]), hasCode("INVALID_INPUT"));
});

it("ограничивает период и количество вариантов; неверное время не становится свободным", () => {
  assert.throws(() => companyWorkWindows({ start: at(0), end: at(32 * 1440) }, 180, 540, 1260), hasCode("INVALID_INPUT"));
  assert.throws(() => companyWorkWindows(horizon, 180, 600, 540), hasCode("INVALID_INPUT"));
  assert.throws(() => freeWorkIntervals(horizon, [horizon], [interval(90, 60)]), hasCode("INVALID_INPUT"));
  assert.throws(() => plan([op("a", "a", 30)], [post("a", "a")], 21), hasCode("INVALID_INPUT"));
  assert.equal(plan([op("a", "a", 30)], [post("a", "a")], 20).length, 20);
  assert.equal(plan([op("a", "a", 30)], [post("a", "a", [], { working: [interval(0, 30)] })], 20).length, 1);
});


it("на детерминированных наборах интервалов совпадает с поминутной моделью доступности", () => {
  let seed = 0x37a19;
  const rand = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  const make = () => Array.from({ length: 1 + rand(12) }, () => {
    const start = rand(100) - 20;
    return interval(start, start + 1 + rand(35));
  });
  const query = interval(0, 60);
  for (let sample = 0; sample < 150; sample++) {
    const working = make(), busy = make();
    const free = freeWorkIntervals(query, working, busy);
    const contains = (intervals: Interval[], instant: number) =>
      intervals.some(window => window.start <= instant && instant < window.end);
    for (let m = 0; m < 60; m++) {
      const instant = at(m);
      assert.equal(contains(free, instant), contains(working, instant) && !contains(busy, instant));
    }
    for (let i = 0; i < free.length; i++) {
      assert.ok(free[i].start < free[i].end);
      assert.ok(free[i].start >= query.start && free[i].end <= query.end);
      if (i) assert.ok(free[i - 1].end < free[i].start);
    }
  }
});

it("holds the same post continuously for seven working days, including nights", () => {
  const h = { start: utc("2026-12-17T07:00:00Z"), end: utc("2026-12-25T17:00:00Z") };
  const working = companyWorkWindows(h, 180, 600, 1200);
  const input = { horizon: h, utcOffset: 180, operations: [op("long", "repair", 4200)],
    posts: [post("p", "repair", [], { working })], limit: 1 };
  assert.deepEqual(planArhRoutes(input), []);
  const [route] = planArhRoutes({ ...input, allowOvernight: true });
  assert.equal(route.segments.length, 1);
  assert.equal(route.segments[0].workplaceId, "p");
  assert.equal(route.segments[0].reservedMinutes, 4200);
  assert.deepEqual(route.segments[0].workIntervals, working.slice(0, 7));
  assert.equal(route.end, working[6].end);
});

it("does not reserve across another vehicle, even during a closed night", () => {
  const h = { start: utc("2026-12-17T16:00:00Z"), end: utc("2026-12-20T17:00:00Z") };
  const working = companyWorkWindows(h, 180, 600, 1200);
  const busy = [{ start: utc("2026-12-17T22:00:00Z"), end: utc("2026-12-17T23:00:00Z") }];
  const input = { horizon: h, utcOffset: 180, operations: [op("long", "repair", 120)],
    posts: [post("p", "repair", busy, { working })], limit: 1, allowOvernight: true };
  assert.equal(planArhRoutes(input)[0].start, working[1].start);
  const [route] = planArhRoutes({ ...input, posts: [post("p", "repair", [], { working })] });
  assert.equal(route.start, h.start);
  assert.equal(route.segments[0].workIntervals?.length, 2);
  assert.equal(route.end, working[1].start + 60 * minute);
});

it("revised estimate prefers one post for the entire 8h job", () => {
  const operations = [op("a", "repair", 120), op("b", "repair", 120, ["a"]),
    op("c", "repair", 120, ["b"]), op("d", "repair", 120, ["c"])];
  const routes = planArhRoutes({ horizon, utcOffset: 180, limit: 1, operations,
    preferSinglePost: true, posts: [post("first", "repair", [interval(300, 540)]),
      post("second", "repair", [], { position: 1 })] });
  assert.equal(routes[0].start, at(0));
  assert.equal(routes[0].end, at(480));
  assert.deepEqual(routes[0].segments.map(s => s.workplaceId), Array(4).fill("second"));
  const later = planArhRoutes({ horizon: { start: at(0), end: at(1980) }, utcOffset: 180, limit: 1, operations,
    preferSinglePost: true, posts: [post("first", "repair", [interval(300, 540)], { working: [horizon, interval(1440, 1980)] }),
      post("second", "repair", [interval(0, 360)], { working: [horizon, interval(1440, 1980)], position: 1 })] });
  assert.equal(later[0].start, at(1440));
  assert.equal(later[0].end, at(1920));
});
