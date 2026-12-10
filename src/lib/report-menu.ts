export type ReportKind = "orders" | "works" | "executors" | "managers" | "debts" | "stock-at" | "ads";

export const TABLE_REPORT_MENU: Record<ReportKind, { label: string; costs?: boolean }> = {
  orders: { label: "Заказ-наряды" },
  works: { label: "Работы" },
  executors: { label: "Механики" },
  managers: { label: "Менеджеры" },
  debts: { label: "Долги" },
  "stock-at": { label: "Склад на дату", costs: true },
  ads: { label: "Реклама" },
};
