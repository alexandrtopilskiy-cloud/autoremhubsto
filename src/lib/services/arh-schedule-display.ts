/** Calendar-only projection. Keep the durable operation/appointment IDs
 * and occupy exactly the same capacity: merge only adjacent same-post
 * segments of the same reservation, not gaps or unrelated appointments. */
export function groupArhIntervals<T extends { id: string; workplaceId: string; stage: string; startAt: Date; endAt: Date; arhReservationId: string | null; ordinal: number | null; amount: number }>(rows: T[]): T[] {
  const result: T[] = [];
  const previous = new Map<string, { row: T; ordinal: number }>();
  for (const row of [...rows].sort((a,b) => a.startAt.getTime() - b.startAt.getTime())) {
    const key = row.arhReservationId;
    const prior = key ? previous.get(key) : undefined;
    if (key && row.ordinal !== null && prior && prior.ordinal + 1 === row.ordinal &&
        prior.row.workplaceId === row.workplaceId && prior.row.stage === row.stage &&
        prior.row.endAt.getTime() === row.startAt.getTime()) {
      prior.row.endAt = row.endAt;
      prior.row.amount += row.amount;
      prior.ordinal = row.ordinal;
    } else {
      const copy = { ...row };
      result.push(copy);
      if (key && row.ordinal !== null) previous.set(key, { row: copy, ordinal: row.ordinal });
    }
  }
  return result;
}

/** Calendar caption only: the client is already in the first line.
 * Old holds have no request number until ARH supplies the snapshot. */
export function arhCalendarCaption(stage: string, requestNumber: string | null, stageLabel: string): string {
  const label = stage === "NEW" ? "Зарезервировано" : stageLabel;
  const number = requestNumber?.trim();
  return number && number !== "ARH" ? `${label} ${number}` : label;
}
