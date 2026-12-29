export type ReportKind = "orders" | "works" | "executors" | "managers" | "debts" | "stock-at" | "material-movements" | "management-balance" | "ads";

export const TABLE_REPORT_MENU: Record<ReportKind, { label: string; costs?: boolean; management?: boolean }> = {
  orders: { label: "Заказ-наряды" },
  works: { label: "Работы" },
  executors: { label: "Механики" },
  managers: { label: "Менеджеры" },
  debts: { label: "Долги" },
  "stock-at": { label: "Склад на дату", costs: true },
  "material-movements": { label: "Материальные движения", costs: true },
  "management-balance": { label: "Управленческий баланс", costs: true, management: true },
  ads: { label: "Реклама" },
};
