/**
 * Pure planning primitives for ARH availability. No database, network, clock,
 * reservation writes or PII. All intervals are half-open UTC epoch milliseconds.
 */
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const GRID_MINUTES = 15;
const GRID = GRID_MINUTES * MINUTE;
export const MAX_PLANNING_DAYS = 31;
export const MAX_OPERATION_MINUTES = MAX_PLANNING_DAYS * 1440;
export const MAX_PLANNING_OPERATIONS = 50;
export const MAX_PLANNING_POSTS = 200;
export const MAX_PLANNING_OPTIONS = 20;
const MAX_INTERVALS = 20_000;

export type Interval = { start: number; end: number };

export type PlanningOperation = {
  id: string;
  // Resolved from explicit ARH mapping before calling the planner.
  workGroupId: string | null;
  // Explicit elapsed minutes, not inferred from norm hours or price.
  durationMinutes: number | null;
  dependsOn: readonly string[];
};

export type PlanningPost = {
  id: string;
  position: number;
  active: boolean;
  workGroupIds: readonly string[];
  // Already-resolved calendars: exceptions replace defaults in the caller.
  working: readonly Interval[];
  // All non-cancelled appointments (and future ARH holds).
  busy: readonly Interval[];
};

export type PlanSegment = {
  operationId: string;
  workplaceId: string;
  start: number;
  end: number;
  durationMinutes: number;
  reservedMinutes: number;
  workIntervals?: Interval[];
};

export type PlannedRoute = {
  start: number;
  end: number;
  segments: PlanSegment[];
};

export type PlanningInput = {
  horizon: Interval;
  utcOffset: number;
  operations: readonly PlanningOperation[];
  posts: readonly PlanningPost[];
  limit: number;
  allowOvernight?: boolean;
  preferSinglePost?: boolean;
};

export type PlanningErrorCode =
  "INVALID_INPUT" | "INVALID_DEPENDENCIES" | "MISSING_MAPPING" | "MISSING_DURATION" | "NO_CAPABLE_POST";

export class PlanningError extends Error {
  constructor(public readonly code: PlanningErrorCode, message: string, public readonly operationId?: string) {
    super(message);
    this.name = "PlanningError";
  }
}

function invalid(message: string): never {
  throw new PlanningError("INVALID_INPUT", message);
}

function checkInterval(interval: Interval) {
  if (!Number.isSafeInteger(interval.start) || !Number.isSafeInteger(interval.end) ||
      Math.abs(interval.start) > 8.64e15 || Math.abs(interval.end) > 8.64e15 ||
      interval.end <= interval.start) invalid("Некорректный интервал времени");
}

function checkHorizon(horizon: Interval) {
  checkInterval(horizon);
  if (horizon.end - horizon.start > MAX_PLANNING_DAYS * DAY) invalid("Слишком большой период планирования");
}

function checkOffset(utcOffset: number) {
  if (!Number.isInteger(utcOffset) || utcOffset < -12 * 60 || utcOffset > 14 * 60) invalid("Некорректный часовой пояс");
}

function validId(id: string) {
  return typeof id === "string" && id.length > 0 && id.length <= 128;
}

/** Company dayStart/dayEnd are minutes after local midnight. No weekday calendar
 * exists yet; apply the company's existing daily default to each date.
 * Callers with a per-post calendar or exceptions supply its actual windows instead.
 */
export function companyWorkWindows(horizon: Interval, utcOffset: number, dayStart: number, dayEnd: number): Interval[] {
  checkHorizon(horizon);
  checkOffset(utcOffset);
  if (!Number.isInteger(dayStart) || !Number.isInteger(dayEnd) ||
      dayStart < 0 || dayEnd > 1440 || dayEnd <= dayStart) invalid("Некорректное рабочее время СТО");
  const shift = utcOffset * MINUTE;
  const firstDay = Math.floor((horizon.start + shift) / DAY) * DAY - shift;
  const result: Interval[] = [];
  for (let day = firstDay; day < horizon.end; day += DAY) {
    const start = Math.max(horizon.start, day + dayStart * MINUTE);
    const end = Math.min(horizon.end, day + dayEnd * MINUTE);
    if (start < end) result.push({ start, end });
  }
  return result;
}

/** Returns the union of clipped intervals, merging touching boundaries.
 * Does not mutate its inputs. Invalid occupancy fails closed, not as free time.
 */
function mergedIntervals(horizon: Interval, intervals: readonly Interval[]): Interval[] {
  const clipped = intervals.map(interval => {
    checkInterval(interval);
    return { start: Math.max(horizon.start, interval.start), end: Math.min(horizon.end, interval.end) };
  }).filter(interval => interval.start < interval.end).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const interval of clipped) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push(interval);
  }
  return merged;
}

/** Working time minus occupied time, with half-open intervals [start, end).
 * Busy intervals can cross a shift or the query boundary.
 */
export function freeWorkIntervals(horizon: Interval, working: readonly Interval[], busy: readonly Interval[]): Interval[] {
  checkHorizon(horizon);
  if (working.length + busy.length > MAX_INTERVALS) invalid("Слишком много интервалов");
  const open = mergedIntervals(horizon, working);
  const occupied = mergedIntervals(horizon, busy);
  const free: Interval[] = [];
  let i = 0;
  for (const window of open) {
    let cursor = window.start;
    while (i < occupied.length && occupied[i].end <= cursor) i++;
    let j = i;
    while (j < occupied.length && occupied[j].start < window.end) {
      const current = occupied[j];
      if (current.start > cursor) free.push({ start: cursor, end: current.start });
      cursor = Math.max(cursor, current.end);
      if (cursor >= window.end) break;
      j++;
    }
    if (cursor < window.end) free.push({ start: cursor, end: window.end });
    // Preserve a busy interval that may also cover a later working window.
    i = j;
  }
  return free;
}

type ReadyOperation = PlanningOperation & { workGroupId: string; durationMinutes: number };

/** Stable topological ordering: dependencies first, input order for independent
 * operations. No vehicle can work on two posts concurrently, even if independent.
 */
function orderedOperations(operations: readonly PlanningOperation[]): ReadyOperation[] {
  if (!operations.length || operations.length > MAX_PLANNING_OPERATIONS) invalid("Некорректное количество работ");
  const ids = new Set<string>();
  const ready: ReadyOperation[] = [];
  for (const operation of operations) {
    if (!validId(operation.id) || ids.has(operation.id)) invalid("Повторяющийся или некорректный идентификатор работы");
    ids.add(operation.id);
    if (!operation.workGroupId || !validId(operation.workGroupId)) {
      throw new PlanningError("MISSING_MAPPING", "Не настроено соответствие группы работ", operation.id);
    }
    const duration = operation.durationMinutes;
    if (duration == null || !Number.isInteger(duration) || duration <= 0 || duration > MAX_OPERATION_MINUTES) {
      throw new PlanningError("MISSING_DURATION", "Укажите допустимую длительность работы в минутах", operation.id);
    }
    ready.push({ ...operation, durationMinutes: duration, workGroupId: operation.workGroupId });
  }
  for (const operation of ready) {
    const deps = operation.dependsOn;
    if (deps.length > MAX_PLANNING_OPERATIONS || new Set(deps).size !== deps.length ||
        deps.some(dep => dep === operation.id || !ids.has(dep))) {
      throw new PlanningError("INVALID_DEPENDENCIES", "Некорректная технологическая зависимость", operation.id);
    }
  }
  const done = new Set<string>();
  const result: ReadyOperation[] = [];
  while (result.length < ready.length) {
    const next = ready.find(operation => !done.has(operation.id) && operation.dependsOn.every(dep => done.has(dep)));
    if (!next) throw new PlanningError("INVALID_DEPENDENCIES", "Цикл в технологическом маршруте");
    result.push(next);
    done.add(next.id);
  }
  return result;
}

type PreparedPost = { id: string; free: Interval[]; working: Interval[]; busy: Interval[] };

function roundStart(instant: number, utcOffset: number) {
  const shift = utcOffset * MINUTE;
  return Math.ceil((instant + shift) / GRID) * GRID - shift;
}

/** First interval that can still fit work at or after the search cursor. */
function firstSlot(free: readonly Interval[], after: number, length: number, utcOffset: number): Interval | null {
  let left = 0, right = free.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (free[middle].end <= after) left = middle + 1;
    else right = middle;
  }
  for (let i = left; i < free.length; i++) {
    const start = roundStart(Math.max(after, free[i].start), utcOffset);
    const end = start + length;
    if (end <= free[i].end) return { start, end };
  }
  return null;
}

/** Consume grid-aligned working time without releasing the physical post. */
export function consumeWorkWindows(working: readonly Interval[], start: number, length: number, utcOffset: number): Interval[] | null {
  const slices: Interval[] = [];
  let remaining = length;
  for (const window of working) {
    if (window.end <= start) continue;
    const from = roundStart(Math.max(start, window.start), utcOffset);
    if (!slices.length && from !== start) return null;
    const capacity = Math.floor((window.end - from) / GRID) * GRID;
    if (capacity <= 0) continue;
    const used = Math.min(remaining, capacity);
    const last = slices.at(-1);
    if (last && last.end === from) last.end = from + used;
    else slices.push({ start: from, end: from + used });
    remaining -= used;
    if (!remaining) return slices;
  }
  return null;
}

function firstOvernightSlot(post: PreparedPost, after: number, length: number, utcOffset: number): (Interval & { workIntervals?: Interval[] }) | null {
  for (const free of post.free) {
    const start = roundStart(Math.max(after, free.start), utcOffset);
    if (start >= free.end) continue;
    const slices = consumeWorkWindows(post.working, start, length, utcOffset);
    if (!slices) continue;
    const end = slices[slices.length - 1].end;
    // The vehicle stays on the post even during closed hours.
    if (post.busy.some(b => b.start < end && b.end > start)) continue;
    return { start, end, ...(slices.length > 1 ? { workIntervals: slices } : {}) };
  }
  return null;
}

function earliestSegment(operation: ReadyOperation, posts: readonly PreparedPost[], after: number, utcOffset: number, allowOvernight: boolean): PlanSegment | null {
  // Reserve whole calendar grid cells and never round the elapsed estimate down.
  const reservedMinutes = Math.ceil(operation.durationMinutes / GRID_MINUTES) * GRID_MINUTES;
  const length = reservedMinutes * MINUTE;
  let best: PlanSegment | null = null;
  for (const post of posts) {
    const slot = allowOvernight ? firstOvernightSlot(post, after, length, utcOffset) : firstSlot(post.free, after, length, utcOffset);
    // Posts are already sorted by position then id; keep that tie-break.
    if (!slot || (best && slot.start >= best.start)) continue;
    best = {
      operationId: operation.id, workplaceId: post.id, ...slot,
      durationMinutes: operation.durationMinutes, reservedMinutes,
    };
  }
  return best;
}

/**
 * Return at most limit complete routes, with distinct increasing first starts.
 * For a fixed topological order, independent post assignment and a sequential
 * vehicle, the earliest feasible placement of each segment dominates a later
 * placement. Gaps (including closed nights) are allowed between operations;
 * with allowOvernight, an individual operation may span closed hours while
 * retaining the same post continuously. This does not optimize
 * all permutations of independent operations or model mechanic availability.
 */
export function planArhRoutes(input: PlanningInput): PlannedRoute[] {
  const { horizon, utcOffset, operations, posts, limit } = input;
  checkHorizon(horizon);
  checkOffset(utcOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PLANNING_OPTIONS) invalid("Некорректное число вариантов");
  if (posts.length > MAX_PLANNING_POSTS) invalid("Слишком много постов");
  const ordered = orderedOperations(operations);
  const ids = new Set<string>();
  let totalIntervals = 0;
  for (const post of posts) {
    if (!validId(post.id) || ids.has(post.id) || !Number.isSafeInteger(post.position)) invalid("Некорректный идентификатор или порядок поста");
    ids.add(post.id);
    if (post.workGroupIds.some(id => !validId(id))) invalid("Некорректная группа поста");
    totalIntervals += post.working.length + post.busy.length;
    if (totalIntervals > MAX_INTERVALS) invalid("Слишком много интервалов");
  }
  const capabilities = new Map<string, PreparedPost[]>();
  const active = posts.filter(post => post.active).sort((a, b) =>
    a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const post of active) {
    const prepared = { id: post.id, free: freeWorkIntervals(horizon, post.working, post.busy),
      working: mergedIntervals(horizon, post.working), busy: mergedIntervals(horizon, post.busy) };
    for (const group of new Set(post.workGroupIds)) {
      const eligible = capabilities.get(group) ?? [];
      eligible.push(prepared);
      capabilities.set(group, eligible);
    }
  }
  for (const operation of ordered) {
    if (!capabilities.has(operation.workGroupId)) {
      throw new PlanningError("NO_CAPABLE_POST", "Нет активного поста для группы работ", operation.id);
    }
  }
  // A revised estimate must not scatter a vehicle between posts simply
  // because the first operation fits the old post. If one post supports
  // every operation, search for the full, continuously occupied block.
  const common = input.preferSinglePost ? capabilities.get(ordered[0].workGroupId)!
    .filter(post => ordered.every(op => capabilities.get(op.workGroupId)!.includes(post))) : [];
  if (common.length) {
    const total = ordered.reduce((sum, op) => sum + Math.ceil(op.durationMinutes / GRID_MINUTES) * GRID, 0);
    const routes: PlannedRoute[] = [];
    let search = horizon.start;
    while (routes.length < limit) {
      let best: PlannedRoute | null = null;
      for (const post of common) {
        let after = search;
        while (after < horizon.end) {
          const slot = input.allowOvernight
            ? firstOvernightSlot(post, after, total, utcOffset)
            : firstSlot(post.free, after, total, utcOffset);
          if (!slot || (best && slot.start > best.start)) break;
          let cursor = slot.start;
          const segments: PlanSegment[] = [];
          for (const op of ordered) {
            const reservedMinutes = Math.ceil(op.durationMinutes / GRID_MINUTES) * GRID_MINUTES;
            const slices = consumeWorkWindows(post.working, cursor, reservedMinutes * MINUTE, utcOffset);
            // A night exactly between operations cannot be represented by
            // this contract without leaving a gap in physical occupancy.
            if (!slices || slices.at(-1)!.end > slot.end) break;
            const end = slices.at(-1)!.end;
            segments.push({ operationId: op.id, workplaceId: post.id, start: cursor, end,
              durationMinutes: op.durationMinutes, reservedMinutes,
              ...(slices.length > 1 ? { workIntervals: slices } : {}) });
            cursor = end;
          }
          if (segments.length === ordered.length && cursor === slot.end) {
            if (!best || slot.start < best.start || (slot.start === best.start && slot.end < best.end)) {
              best = { start: slot.start, end: slot.end, segments };
            }
            break;
          }
          after = slot.start + GRID;
        }
      }
      if (!best) break;
      routes.push(best);
      search = best.start + GRID;
    }
    return routes;
  }
  const routes: PlannedRoute[] = [];
  let search = horizon.start;
  while (routes.length < limit) {
    let cursor = search;
    const segments: PlanSegment[] = [];
    for (const operation of ordered) {
      const slot = earliestSegment(operation, capabilities.get(operation.workGroupId)!, cursor, utcOffset, input.allowOvernight === true);
      // Later starting routes cannot finish sooner under this fixed order.
      if (!slot) return routes;
      segments.push(slot);
      cursor = slot.end;
    }
    const start = segments[0].start;
    routes.push({ start, end: cursor, segments });
    search = start + GRID;
  }
  return routes;
}
