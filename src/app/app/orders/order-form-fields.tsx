import Link from "next/link";
import type { ReactNode } from "react";
import { Card, Field, Input, Select } from "@/components/ui";
import { DictList } from "@/components/dict-list";

const TABS = [
  { key: "info", label: "Информация и запись" },
  { key: "inspection", label: "Акт осмотра" },
  { key: "lines", label: "Работы и запчасти" },
  { key: "recommendations", label: "Рекомендации" },
  { key: "payment", label: "Оплата" },
  { key: "client", label: "Свод по клиенту" },
  { key: "documents", label: "Документы по авто" },
] as const;
type Tab = (typeof TABS)[number]["key"];

export function orderTab(value?: string): Tab {
  return TABS.find(({ key }) => key === value)?.key ?? "info";
}

export function OrderTabs({ orderId, tab, counts = {}, hasDebt }: {
  orderId?: string;
  tab: Tab;
  counts?: Partial<Record<Tab, number>>;
  hasDebt?: boolean;
}) {
  return (
    <nav aria-label="Разделы заказ-наряда" className="flex flex-wrap gap-x-6 gap-y-1 border-b border-slate-200">
      {TABS.map(({ key, label }, index) => {
        const active = key === tab;
        const className = `-mb-px flex items-center gap-1.5 border-b-2 py-2 text-[15px] ${active
          ? "border-blue-500 font-medium text-blue-600" : "border-transparent text-slate-600"}`;
        const caption = <>{index + 1}. {label}</>;
        return orderId ? (
          <Link key={key} href={`/app/orders/${orderId}?tab=${key}`} scroll={false} aria-current={active ? "page" : undefined}
            className={`${className} hover:text-blue-600`}>
            {caption}
            {!!counts[key] && <span className="rounded-full bg-slate-100 px-1.5 text-xs font-medium text-slate-600">{counts[key]}</span>}
            {key === "payment" && hasDebt && <span className="rounded-full bg-red-600 px-1.5 text-xs font-medium text-white">долг</span>}
          </Link>
        ) : (
          <span key={key} aria-current={active ? "page" : undefined} aria-disabled={!active || undefined}
            className={active ? className : `${className} opacity-60`}>{caption}</span>
        );
      })}
    </nav>
  );
}

export function OrderCustomerVehicle({ customer, vehicle }: { customer: ReactNode; vehicle: ReactNode }) {
  return (
    <Card>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <section aria-label="Клиент" className="min-w-0">
          <h2 className="mb-3 font-semibold">Клиент</h2>
          {customer}
        </section>
        <section aria-label="Автомобиль" className="min-w-0 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-4">
          <h2 className="mb-3 font-semibold">Автомобиль</h2>
          {vehicle}
        </section>
      </div>
    </Card>
  );
}

export function OrderReasonFields({ managers, managerId, reason, comment, reasons, disabled, form }: {
  managers: { id: string; name: string }[];
  managerId?: string | null;
  reason?: string | null;
  comment?: string | null;
  reasons: string[];
  disabled?: boolean;
  form?: string;
}) {
  return (
    <Card title="Причина обращения">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Ответственный">
          <Select form={form} name="managerId" defaultValue={managerId ?? ""} disabled={disabled}>
            <option value="">Не указан</option>
            {managers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Field>
        <Field label="Причина обращения" className="min-w-48 flex-1">
          <Input form={form} name="reason" list="repair-kinds" defaultValue={reason ?? ""} disabled={disabled} />
          <DictList id="repair-kinds" items={reasons} />
        </Field>
        <Field label="Комментарий" className="w-full">
          <Input form={form} name="comment" defaultValue={comment ?? ""} disabled={disabled} />
        </Field>
      </div>
    </Card>
  );
}
