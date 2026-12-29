import { can, type Flag, type Permissions, type Section } from "./permissions";
import { TABLE_REPORT_MENU } from "./report-menu";

export type MenuIcon = "service" | "schedule" | "stock" | "money" | "reports" | "catalog" | "manage" | "help" | "developer" | "workstation";
export type MenuLink = { href: string; section?: Section; flag?: Flag; management?: boolean; label: string };
export type MenuItem = { key: string; label: string; icon: MenuIcon; href?: string; section?: Section; children?: MenuLink[] };

/** Главное меню кабинета (левая колонка): разделы и их подменю. */
export const MENU: MenuItem[] = [
  {
    key: "service",
    label: "СТО",
    icon: "service",
    children: [
      { href: "/app/orders", section: "orders", label: "Заказ-наряды" },
      { href: "/app/recommendations", section: "orders", label: "Рекомендации" },
    ],
  },
  { key: "schedule", label: "Запись", icon: "schedule", href: "/app/schedule", section: "schedule" },
  {
    key: "stock",
    label: "Склад",
    icon: "stock",
    children: [
      { href: "/app/stock/receipts", section: "stock", label: "Приход товара" },
      { href: "/app/stock/requests", section: "stock", label: "Требования на запчасти" },
    ],
  },
  {
    key: "money",
    label: "Деньги",
    icon: "money",
    children: [
      { href: "/app/cash", section: "cash", label: "Касса" },
      { href: "/app/cash/flow", section: "cash", label: "Движение денег (ДДС)" },
      { href: "/app/staff/payroll", section: "staff", label: "Зарплата" },
    ],
  },
  {
    key: "reports", label: "Отчёты", icon: "reports",
    children: [
      { href: "/app/reports", section: "reports", label: "Монитор" },
      { href: "/app/reports/stock", section: "stock", label: "Склад" },
      ...Object.entries(TABLE_REPORT_MENU).map(([kind, { label, costs, management }]): MenuLink => ({
        href: `/app/reports/${kind}`, section: "reports", label, flag: costs ? "costs" : undefined, management,
      })),
    ],
  },
  {
    key: "catalog",
    label: "Справочники",
    icon: "catalog",
    children: [
      { href: "/app/clients", section: "clients", label: "Клиенты" },
      { href: "/app/staff", section: "staff", label: "Сотрудники" },
      { href: "/app/catalog/works", section: "catalog", label: "Работы" },
      { href: "/app/catalog/products", section: "catalog", label: "Товары и материалы" },
      { href: "/app/stock/suppliers", section: "stock", label: "Поставщики" },
      { href: "/app/catalog/cars", section: "catalog", label: "Автомобили" },
      { href: "/app/catalog/prices", section: "catalog", label: "Категории цен" },
      { href: "/app/catalog/dictionaries", section: "catalog", label: "Общие справочники" },
      { href: "/app/excel", section: "catalog", label: "Загрузка из Excel" },
    ],
  },
];

/** Маршруты вне меню, которые по-прежнему открываются во вкладках рабочего стола. */
export const WORKSPACE_LINKS: MenuLink[] = [
  { href: "/app/estimates", section: "orders", label: "Калькуляции" },
  { href: "/app/documents", section: "documents", label: "Все документы" },
];

/** Нижняя часть меню, как «Управление» в АвтоДилере. */
export const MENU_BOTTOM: MenuItem[] = [
  {
    key: "manage",
    label: "Управление",
    icon: "manage",
    children: [
      { href: "/app/settings/users", section: "settings", label: "Пользователи и доступ" },
      { href: "/app/settings", section: "settings", label: "Настройки компании" },
      { href: "/app/settings/integrations", section: "settings", label: "Интеграции" },
      { href: "/app/settings/money", section: "settings", label: "Статьи и счета" },
      { href: "/app/settings/roles", section: "settings", label: "Роли и права" },
      { href: "/app/documents/trash", section: "documents", label: "Корзина" },
    ],
  },
  { key: "help", label: "Справка — FAQ", icon: "help", href: "/app/help" },
];

/** Меню с учётом прав: пункт виден, если есть хотя бы просмотр раздела; пустые группы скрываются. */
export function allowedMenu(p: Permissions, menu: MenuItem[] = MENU): MenuItem[] {
  return menu.flatMap((m) => {
    if (m.children) {
      const children = m.children.filter((c) => (!c.section || can(p, c.section)) && (!c.flag || p.flags[c.flag]) && (!c.management || (can(p, "cash") && can(p, "staff") && can(p, "stock"))));
      return children.length ? [{ ...m, children }] : [];
    }
    return m.section && !can(p, m.section) ? [] : [m];
  });
}

/** Все ссылки меню одним списком. */
export const menuLinks = (menu: MenuItem[]): MenuLink[] =>
  menu.flatMap((m) => m.children ?? (m.href ? [{ href: m.href, section: m.section, label: m.label }] : []));

/** Пункт меню, к которому относится страница: самая длинная совпавшая ссылка. */
export function activeLink(links: MenuLink[], pathname: string): MenuLink | undefined {
  return links
    .filter((l) => pathname === l.href || pathname.startsWith(l.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/**
 * Ключ вкладки рабочей области: у списка — ссылка меню, у документа или карточки — ссылка меню и id
 * (/app/orders/abc), так что каждый документ открывается своей вкладкой, а его подстраницы (печать, акт) — в ней же.
 */
export function tabKey(link: MenuLink, pathname: string): string {
  if (pathname === link.href) return link.href;
  return `${link.href}/${pathname.slice(link.href.length + 1).split("/")[0]}`;
}
