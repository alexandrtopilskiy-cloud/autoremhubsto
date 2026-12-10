"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { BusyBar } from "../busy";
import { activeLink, menuLinks, tabKey, type MenuItem, type MenuLink } from "@/lib/nav";
import { Icon } from "./icons";
import { CLOSE_TAB_EVENT, TAB_TITLE_EVENT, tabTitles } from "./tab-title";

const VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "dev";
const WORKSPACE = "/app";
const SEARCH_TAB: MenuLink = { href: "/app/search", label: "Поиск" };

type User = { name: string; company: string; role: string };

const read = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};

export function AppShell({
  menu,
  bottom,
  workspaceLinks,
  user,
  logout,
  children,
}: {
  menu: MenuItem[];
  bottom: MenuItem[];
  workspaceLinks: MenuLink[];
  user: User;
  logout: () => Promise<void>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const home = pathname === WORKSPACE;
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const links = [...menuLinks([...menu, ...bottom]), ...workspaceLinks];
  const active = pathname === SEARCH_TAB.href ? SEARCH_TAB : activeLink(links, pathname);

  useEffect(() => setCollapsed(read("ar.menu.collapsed", false)), []);
  useEffect(() => setDrawer(false), [pathname]);

  const toggle = () => {
    setCollapsed(!collapsed);
    write("ar.menu.collapsed", !collapsed);
  };

  return (
    <div className="silver-workspace flex h-dvh gap-2 overflow-hidden md:gap-3 md:p-2 print:block print:gap-0 print:p-0 print:h-auto print:overflow-visible">
      <BusyBar />
      <aside
        className={`silver-sidebar relative z-30 hidden shrink-0 flex-col text-slate-900 rounded-xl transition-[width] md:flex print:hidden ${collapsed ? "w-14" : "w-[204px]"}`}
      >
        <Sidebar menu={menu} bottom={bottom} user={user} logout={logout} active={active} collapsed={collapsed} />
        <button
          type="button"
          onClick={toggle}
          className="absolute top-5 -right-3 z-40 flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 shadow hover:text-blue-600"
          aria-label={collapsed ? "Развернуть меню" : "Свернуть меню"}
          title={collapsed ? "Развернуть меню" : "Свернуть меню"}
        >
          <Icon name="collapse" className={`h-4 w-4 ${collapsed ? "rotate-180" : ""}`} />
        </button>
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-50 flex md:hidden print:hidden">
          <aside className="silver-sidebar flex w-72 max-w-[85vw] flex-col overflow-y-auto rounded-r-xl text-slate-900">
            <Sidebar menu={menu} bottom={bottom} user={user} logout={logout} active={active} collapsed={false} drawer />
          </aside>
          <button type="button" className="flex-1 bg-black/40" aria-label="Закрыть меню" onClick={() => setDrawer(false)} />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col md:gap-2 print:block">
        <Suspense fallback={<div className="silver-toolbar h-11 shrink-0 print:hidden" />}>
          <TabBar active={active} onMenu={() => setDrawer(true)} />
        </Suspense>
        <main className={`min-h-0 flex-1 overflow-auto px-4 py-5 md:px-5 print:overflow-visible print:p-0 ${home ? "flex flex-col" : ""}`}>
          {children}
        </main>
      </div>
    </div>
  );
}

function Sidebar({
  menu,
  bottom,
  user,
  logout,
  active,
  collapsed,
  drawer = false,
}: {
  menu: MenuItem[];
  bottom: MenuItem[];
  user: User;
  logout: () => Promise<void>;
  active?: MenuLink;
  collapsed: boolean;
  drawer?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const entries = (items: MenuItem[], up: boolean) =>
    items.map((m) => (
      <MenuEntry key={m.key} item={m} active={active} collapsed={collapsed} drawer={drawer} up={up} open={open === m.key} setOpen={setOpen} />
    ));
  return (
    <>
      <Link href={WORKSPACE} className={`flex h-[72px] shrink-0 items-center gap-2.5 ${collapsed ? "px-3" : "px-4"}`} title={`AutoRemHub, версия ${VERSION}`}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center silver-brand rounded-lg text-sm font-bold text-white">
          A
        </span>
        {!collapsed && (
          <span className="leading-tight">
            <span className="block text-[13px] font-bold tracking-tight">STO.AUTOREMHUB</span>
            <span className="block text-[11px] text-slate-600">версия {VERSION}</span>
          </span>
        )}
      </Link>
      <nav aria-label="Главное меню" className="flex flex-1 flex-col justify-between pb-2">
        <ul>{entries(menu, false)}</ul>
        <ul>{entries(bottom, true)}</ul>
      </nav>
      <div className="shrink-0 border-t border-slate-300/70 px-4 py-3 text-sm">
        <div className="flex items-center gap-2.5" title={`${user.company} · ${user.name} (${user.role})`}>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-300 text-sm font-medium">
            {user.name.slice(0, 1).toUpperCase()}
          </span>
          {!collapsed && (
            <span className="min-w-0 leading-tight">
              <span className="block truncate">{user.name}</span>
              <span className="block truncate text-xs text-slate-600">{user.company}</span>
            </span>
          )}
        </div>
        <form action={logout} className="mt-2">
          <button className="flex items-center gap-2 text-xs text-slate-600 hover:text-slate-900" title="Выйти">
            <Icon name="logout" className="h-4 w-4" />
            {!collapsed && "Выйти"}
          </button>
        </form>
      </div>
    </>
  );
}

const row = "silver-menu-row mx-1 flex h-10 w-[calc(100%-0.5rem)] items-center gap-3 rounded-lg px-3 text-left text-[14px]";

function MenuEntry({
  item,
  active,
  collapsed,
  drawer,
  up,
  open,
  setOpen,
}: {
  item: MenuItem;
  active?: MenuLink;
  collapsed: boolean;
  drawer: boolean;
  up: boolean;
  open: boolean;
  setOpen: (k: string | null) => void;
}) {
  const here = item.children ? item.children.some((c) => c.href === active?.href) : item.href === active?.href;
  const label = !collapsed && <span className="flex-1 truncate">{item.label}</span>;
  const icon = <Icon name={item.icon} className="h-5 w-5 shrink-0" />;

  if (!item.children) {
    return (
      <li>
        <Link href={item.href!} className={`${row} ${here ? "silver-menu-current font-medium" : ""}`} title={collapsed ? item.label : undefined}>
          {icon}
          {label}
        </Link>
      </li>
    );
  }

  // в мобильном меню подменю раскрывается списком под пунктом
  if (drawer) {
    const expanded = open || here;
    return (
      <li>
        <button type="button" className={`${row} ${here ? "silver-menu-current font-medium" : ""}`} onClick={() => setOpen(open ? null : item.key)} aria-expanded={expanded}>
          {icon}
          {label}
          <span aria-hidden="true" className={`size-1.5 shrink-0 border-r border-b border-current opacity-70 transition-transform ${expanded ? "rotate-45" : "-rotate-45"}`} />
        </button>
        {expanded && (
          <ul className="bg-white/45 py-1">
            {item.children.map((c) => (
              <li key={c.href}>
                <Link href={c.href} className={`block py-2 pr-4 pl-12 text-sm hover:bg-white/75 ${c.href === active?.href ? "font-semibold text-slate-900" : "text-slate-700"}`}>
                  {c.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  }

  return (
    <li className="relative" onMouseEnter={() => setOpen(item.key)} onMouseLeave={() => setOpen(null)}>
      <button
        type="button"
        className={`${row} ${here ? "silver-menu-current" : open ? "bg-white/75" : ""} ${here ? "font-medium" : ""}`}
        onClick={() => setOpen(open ? null : item.key)}
        aria-expanded={open}
        aria-haspopup="menu"
        title={collapsed ? item.label : undefined}
      >
        {icon}
        {label}
        {!collapsed && <span aria-hidden="true" className="size-1.5 shrink-0 -rotate-45 border-r border-b border-current opacity-70" />}
      </button>
      {open && (
        <div className={`absolute left-full z-50 ${up ? "bottom-0" : "top-0"} min-w-60 silver-menu-popup rounded-xl py-1.5`} role="menu" aria-label={item.label}>
          {collapsed && <div className="px-5 pt-1 pb-2 text-xs tracking-wide text-slate-600 uppercase">{item.label}</div>}
          {item.children.map((c) => (
            <Link
              key={c.href}
              href={c.href}
              role="menuitem"
              onClick={() => setOpen(null)}
              className={`block px-5 py-2 text-[14px] whitespace-nowrap hover:bg-white/75 ${c.href === active?.href ? "bg-slate-200 font-semibold text-slate-900" : "text-slate-800"}`}
            >
              {c.label}
            </Link>
          ))}
        </div>
      )}
    </li>
  );
}

type Tab = { key: string; label: string; href: string; doc?: boolean };

const MAX_TABS = 15;
const STORE = "ar.tabs.v2";
const save = (tabs: Tab[]) => write(STORE, tabs);
/** Вкладка, к которой относится адрес: сама вкладка или её подстраница. */
const owns = (key: string, path: string) => path === key || path.startsWith(key + "/");

/**
 * Полоса вкладок рабочей области, как в АвтоДилере: каждый список, справочник и документ открывается
 * своей вкладкой. При открытии рабочей области список вкладок очищается.
 */
function TabBar({ active, onMenu }: { active?: MenuLink; onMenu: () => void }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const [tabs, setTabs] = useState<Tab[] | null>(null);
  const current = pathname + (search ? `?${search}` : "");
  const key = active ? tabKey(active, pathname) : undefined;
  const activeHref = active?.href;
  const activeLabel = active?.label;

  useEffect(() => {
    if (pathname === WORKSPACE) {
      save([]);
      setTabs([]);
      return;
    }
    if (!activeHref || !activeLabel || !key) return;
    setTabs(() => {
      const saved = read<unknown>(STORE, []);
      const list = Array.isArray(saved) ? saved.filter((tab): tab is Tab =>
        tab && typeof tab.key === "string" && tab.key.startsWith("/app/") &&
        typeof tab.href === "string" && tab.href.startsWith("/app/") &&
        typeof tab.label === "string" && (!tab.doc || tab.doc === true),
      ) : [];
      const i = list.findIndex((t) => t.key === key);
      const fallback = key.endsWith("/new") ? `${activeLabel}: новый` : activeLabel;
      const label = key === activeHref ? activeLabel : (tabTitles.get(pathname) ?? (i >= 0 ? list[i].label : fallback));
      const tab = { key, label, href: current, doc: key !== activeHref };
      const next = i >= 0 ? list.map((t, j) => (j === i ? tab : t)) : [...list, tab].slice(-MAX_TABS);
      save(next);
      return next;
    });
  }, [activeHref, activeLabel, key, current, pathname]);

  // название документа приходит со страницы (TabTitle)
  useEffect(() => {
    const onTitle = (e: Event) => {
      const { path, title } = (e as CustomEvent<{ path: string; title: string }>).detail;
      setTabs((list) => {
        const own = list?.find((t) => t.doc && owns(t.key, path));
        if (!list || !own || own.label === title) return list;
        const next = list.map((t) => (t === own ? { ...t, label: title } : t));
        save(next);
        return next;
      });
    };
    window.addEventListener(TAB_TITLE_EVENT, onTitle);
    return () => window.removeEventListener(TAB_TITLE_EVENT, onTitle);
  }, []);

  // «Выйти» из документа: вкладку документа закрываем, переход к списку делает сам документ
  useEffect(() => {
    const onClose = (e: Event) => {
      const { path } = (e as CustomEvent<{ path: string }>).detail;
      setTabs((list) => {
        if (!list) return list;
        const next = list.filter((t) => !(t.doc && owns(t.key, path)));
        if (next.length === list.length) return list;
        save(next);
        return next;
      });
    };
    window.addEventListener(CLOSE_TAB_EVENT, onClose);
    return () => window.removeEventListener(CLOSE_TAB_EVENT, onClose);
  }, []);

  // До чтения из браузера показываем текущий раздел, если открыли его по прямой ссылке.
  const shown = pathname === WORKSPACE ? [] : tabs ?? (active && key ? [{ key, label: active.label, href: current }] : []);

  const close = (k: string) => {
    const i = shown.findIndex((t) => t.key === k);
    const next = shown.filter((t) => t.key !== k);
    setTabs(next);
    save(next);
    if (k === key) router.replace(next[Math.min(i, next.length - 1)]?.href ?? WORKSPACE);
  };

  const closeAll = () => {
    save([]);
    setTabs([]);
    router.replace(WORKSPACE);
  };

  return (
    <div className="silver-toolbar flex h-11 shrink-0 items-stretch md:rounded-xl print:hidden">
      <button type="button" onClick={onMenu} className="px-3 text-slate-600 md:hidden" aria-label="Открыть меню">
        <Icon name="burger" />
      </button>
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto" role="tablist" aria-label="Открытые вкладки">
        {shown.map((t) => {
          const on = t.key === key;
          return (
            <div
              key={t.key}
              className={`group flex w-52 min-w-32 shrink items-center mx-0.5 my-1 rounded-lg border border-transparent text-[13px] ${on ? "border-white/80 bg-white/80 font-medium text-slate-900 shadow-sm" : "text-slate-600 hover:bg-white/60"}`}
            >
              <Link href={t.href} role="tab" aria-selected={on} className="min-w-0 flex-1 truncate py-2 pl-3">
                {t.label}
              </Link>
              <button
                type="button"
                onClick={() => close(t.key)}
                className="mr-1.5 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label={`Закрыть вкладку ${t.label}`}
              >
                <Icon name="close" className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>
      {shown.length > 0 && (
        <button
          type="button"
          onClick={closeAll}
          aria-label="Закрыть все вкладки"
          title="Закрыть все вкладки"
          className="flex shrink-0 items-center gap-1.5 px-2 text-xs text-slate-600 hover:bg-slate-200 hover:text-slate-900"
        >
          <Icon name="close" className="h-4 w-4" />
          <span className="hidden sm:inline">Закрыть все вкладки</span>
        </button>
      )}
      <form action="/app/search" role="search" className="flex items-center px-3">
        <label className="relative">
          <Icon name="search" className="pointer-events-none absolute top-1.5 left-2 h-3.5 w-3.5 text-slate-400" />
          <input
            name="q"
            placeholder="Поиск везде"
            aria-label="Поиск везде"
            className="w-32 rounded-md border border-white/75 bg-white/75 py-1 pr-2 pl-7 text-[13px] outline-none focus:bg-white sm:focus:w-56 focus:ring-1 focus:ring-blue-400 sm:w-44"
          />
        </label>
      </form>
    </div>
  );
}
