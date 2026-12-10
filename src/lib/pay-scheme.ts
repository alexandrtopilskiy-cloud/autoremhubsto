// Схема начисления зарплаты (8.2): чистые функции, общие для расчёта зарплаты, отчётов и сводки заказ-наряда.
import type { Employee, PayBase, Prisma } from "@prisma/client";
import { lineTotal } from "./money";

type Scheme = Pick<Employee, "workPercent" | "workBase" | "salesPercent" | "itemsPercent" | "itemsBase" | "paidOnly">;
type Line = { qty: number; price: number; discount: number; discountSum?: number | null };

export const PAY_BASES: { value: PayBase; label: string }[] = [
  { value: "PRICE", label: "от стоимости без скидки" },
  { value: "FINAL", label: "от конечной стоимости" },
  { value: "PROFIT", label: "от прибыли" },
];

const pct = (sum: number, p: number) => Math.round((sum * p) / 100);

/** Вознаграждение исполнителя за одну работу. */
export function executorReward(
  w: { normHours: Prisma.Decimal | number; price: number; discount: number; discountSum?: number | null; work?: { executorPercent: number | null } | null },
  e: Scheme,
) {
  const line = { qty: Number(w.normHours), price: w.price, discount: w.discount, discountSum: w.discountSum };
  const base = e.workBase === "PRICE" ? Math.round(line.qty * line.price) : lineTotal(line);
  return { base, percent: w.work?.executorPercent ?? e.workPercent, reward: pct(base, w.work?.executorPercent ?? e.workPercent) };
}

/** Вознаграждение менеджера за заказ-наряд: % от работ и % от товаров (от стоимости, конечной стоимости или прибыли). */
export function managerReward(o: { works: Line[]; items: Line[] }, itemsCost: number, e: Scheme) {
  const works = o.works.reduce((s, l) => s + lineTotal(l), 0);
  const final = o.items.reduce((s, l) => s + lineTotal(l), 0);
  const items =
    e.itemsBase === "PRICE"
      ? o.items.reduce((s, l) => s + Math.round(l.qty * l.price), 0)
      : e.itemsBase === "PROFIT"
        ? final - itemsCost
        : final;
  return pct(works, e.salesPercent) + pct(items, e.itemsPercent ?? e.salesPercent);
}

type ManagedLine = Omit<Line, "qty"> & { manager: Employee | null };
type ManagedOrder = {
  status: "DRAFT" | "POSTED";
  manager: Employee | null;
  works: (ManagedLine & { normHours: Prisma.Decimal })[];
  items: (ManagedLine & { qty: Prisma.Decimal; productId: string | null; cost: number | null })[];
};

export function managerAllocations(order: ManagedOrder, costs: ReadonlyMap<string, number> | undefined) {
  type Group = { manager: Employee | null; works: Line[]; items: Line[]; cost: number };
  const groups = new Map<string, Group>();
  const byManager = (lineManager: Employee | null) => {
    // Старые проведённые наряды могли хранить менеджера только в шапке.
    const manager = lineManager ?? (order.status === "POSTED" ? order.manager : null);
    const key = manager?.id ?? "";
    let group = groups.get(key);
    if (!group) {
      group = { manager, works: [], items: [], cost: 0 };
      groups.set(key, group);
    }
    return group;
  };

  for (const work of order.works) byManager(work.manager).works.push({ ...work, qty: Number(work.normHours) });
  for (const item of order.items) {
    const group = byManager(item.manager);
    const qty = Number(item.qty);
    const stockCost = item.productId ? costs?.get(item.productId) : undefined;
    const cost = order.status === "POSTED" ? item.cost ?? stockCost : stockCost;
    group.items.push({ ...item, qty });
    group.cost += Math.round(qty * (cost ?? 0));
  }
  if (!groups.size && order.status === "POSTED") byManager(null);

  return [...groups.values()].map(({ manager, works, items, cost }) => ({
    manager,
    works: works.reduce((sum, line) => sum + lineTotal(line), 0),
    items: items.reduce((sum, line) => sum + lineTotal(line), 0),
    reward: manager ? managerReward({ works, items }, cost, manager) : 0,
  }));
}
