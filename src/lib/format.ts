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

/** Дополнительная буква различает совпадающие номера из импорта. */
export const docNo = (kind: string, n: number, prefix?: string | null, branch?: string | null) =>
  `${kind}-${branch ? `${branch}-` : ""}${prefix ?? ""}${branch ? String(n).padStart(4, "0") : n}`;
export const orderNo = (n: number, prefix?: string | null, branch?: string | null) => docNo("ЗН", n, prefix, branch);
export const receiptNo = (n: number, prefix?: string | null, branch?: string | null) => docNo("ПН", n, prefix, branch);
export const saleNo = (n: number, prefix?: string | null, branch?: string | null) => docNo("РТ", n, prefix, branch);

export const formatQty = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 3 });
