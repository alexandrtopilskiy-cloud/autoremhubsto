export function formatDate(d: Date | null | undefined, withTime = false): string {
  if (!d) return "";
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
    timeZone: "Europe/Moscow",
  });
}

export function vehicleTitle(v: { make: string; model: string; year?: number | null; plate?: string | null }): string {
  return [v.make, v.model, v.year, v.plate].filter(Boolean).join(" ");
}

export type DocumentFormat = { branchPrefix: string | null; documentNumberWidth: number | null };

/** Дополнительная буква различает совпадающие номера из импорта. */
export function docNo(kind: string, n: number, prefix?: string | null, format?: DocumentFormat) {
  const branch = format?.branchPrefix;
  const width = format?.documentNumberWidth ?? (branch ? 4 : 0);
  return `${kind}-${branch ? `${branch}-` : ""}${prefix ?? ""}${String(n).padStart(width, "0")}`;
}
export const orderNo = (n: number, prefix?: string | null, format?: DocumentFormat) => docNo("ЗН", n, prefix, format);
export const receiptNo = (n: number, prefix?: string | null, format?: DocumentFormat) => docNo("ПН", n, prefix, format);
export const saleNo = (n: number, prefix?: string | null, format?: DocumentFormat) => docNo("РТ", n, prefix, format);

export const formatQty = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 3 });

const oneDay = 86400000;

const timeZone = new Intl.DateTimeFormat("en", { timeZone: "Europe/Moscow", timeZoneName: "longOffset" });
export function calendarDay(value: string, next = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const utc = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(utc.valueOf()) || utc.toISOString().slice(0, 10) !== value) return null;
  const day = next ? new Date(utc.valueOf() + oneDay).toISOString().split("T")[0] : value;
  const local = new Date(`${day}T00:00:00+03:00`);
  const offset = timeZone.formatToParts(local).find((part) => part.type === "timeZoneName")?.value.slice(3) || "+00:00";
  return new Date(`${day}T00:00:00${offset}`);
}
