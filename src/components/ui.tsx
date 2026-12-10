import Link from "next/link";
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";
import { TabTitle } from "./app-shell/tab-title";

export function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex flex-col gap-1 text-sm ${className}`}>
      <span className="text-slate-600">{label}</span>
      {children}
    </label>
  );
}

const control = "silver-control rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-slate-600 focus:ring-1 focus:ring-slate-500";

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input 
      {...props} 
      className={`${control} ${props.className ?? ""}`} 
      suppressHydrationWarning={true} // <--- Добавляем эту строку
    />
  );
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${control} ${props.className ?? ""}`} />;
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="silver-card rounded-xl border p-4">
      {(title || actions) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

const plus =
  "flex h-12 w-12 shrink-0 items-center justify-center rounded-lg silver-primary text-3xl leading-none font-light print:hidden";

/** Шапка раздела с заголовком и действиями. */
export function PageTitle({
  children,
  actions,
  notice,
  create,
  createLabel = "Добавить",
  tab,
}: {
  children: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  create?: string;
  createLabel?: string;
  /** Название вкладки рабочей области для документа или карточки. */
  tab?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
      {tab && <TabTitle title={tab} />}
      <div className="flex items-center gap-4">
        {create &&
          // ссылку #new открываем обычным переходом: только так срабатывает :target у формы
          (create.startsWith("#") ? (
            <a href={create} className={plus} aria-label={createLabel} title={createLabel}>
              +
            </a>
          ) : (
            <Link href={create} className={plus} aria-label={createLabel} title={createLabel}>
              +
            </Link>
          ))}
        <h1 className="text-[28px] leading-tight font-bold tracking-tight">{children}</h1>
      </div>
      {notice}
      {actions}
    </div>
  );
}

/** Форма создания, которая раскрывается по «+» в шапке раздела (ссылка #new). */
export function NewPanel({ children }: { children: ReactNode }) {
  return (
    <div id="new" className="hidden scroll-mt-4 target:block">
      {children}
    </div>
  );
}

export function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "green" | "blue" | "amber" | "red" }) {
  const t = {
    slate: "bg-slate-100 text-slate-700",
    red: "bg-red-100 text-red-800",
    green: "bg-green-100 text-green-800",
    blue: "bg-blue-100 text-blue-800",
    amber: "bg-amber-100 text-amber-800",
  }[tone];
  return <span className={`inline-block rounded-md px-2 py-0.5 text-xs font-medium ${t}`}>{children}</span>;
}

export const th = "px-3 py-3 text-left text-[13px] font-semibold text-slate-500";
export const td = "px-3 py-2.5 align-top";
