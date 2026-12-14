import Link from "next/link";
import { FilterSelect, Pager, PreviewHead, PreviewRow, SortTh } from "@/components/list-view";
import { Field, Input, PageTitle, Select, td, th } from "@/components/ui";
import { ListRow, PreviewPane } from "@/components/preview-pane";
import { requireSession } from "@/lib/auth";
import { formatDate, orderNo, vehicleTitle } from "@/lib/format";
import { listHref, parseListQuery, PER_PAGE } from "@/lib/list-query";
import { formatRub } from "@/lib/money";
import { listEmployees } from "@/lib/services/employees";
import { ORDER_FILTERS, ORDER_SORTS, searchOrders, type OrderQuery } from "@/lib/services/lists";
import { getOrder } from "@/lib/services/orders";
import { getCompany } from "@/lib/services/settings";
import { can } from "@/lib/permissions";
import { TrashButton } from "@/components/trash-button";
import { IconLink } from "@/components/icon-button";
import { trashDocAction } from "@/app/app/trash-actions";
import { previewSession } from "@/lib/preview";
import { LiveForm } from "@/components/busy";
import { ORDER_PROGRESS } from "@/lib/order-progress";
import { CloseCreatedOrderTab } from "./new/close-created-order-tab";
import { OrderProgressBadge } from "./order-progress-badge";

const PATH = "/app/orders";

async function Preview({ companyId, id, query }: { companyId: string; id: string; query: OrderQuery }) {
  const { documentFormat } = await requireSession();
  const o = await getOrder(companyId, id).catch(() => null);
  if (!o) return null;
  return (
    <>
      <PreviewHead title={`${orderNo(o.number, o.numberPrefix, documentFormat)} от ${formatDate(o.acceptedAt)}`} href={`/app/orders/${o.id}`} close={listHref(PATH, query, { preview: "" })} />
      <PreviewRow label="Статус"><OrderProgressBadge source={{ status: o.status, appointments: o.appointments }} renderedAt={Date.now()} /></PreviewRow>
      <PreviewRow label="Клиент">
        <Link href={`/app/clients/${o.clientId}`} className="text-blue-600 hover:underline">
          {o.client.name}
        </Link>
      </PreviewRow>
      <PreviewRow label="Телефон">{o.client.phone}</PreviewRow>
      <PreviewRow label="Автомобиль">{o.vehicle ? vehicleTitle(o.vehicle) : null}</PreviewRow>
      <PreviewRow label="Пробег">{o.mileage ? `${o.mileage.toLocaleString("ru-RU")} км` : null}</PreviewRow>
      <PreviewRow label="Менеджер">{o.manager?.name}</PreviewRow>
      <PreviewRow label="Предприятие">{o.organization?.name}</PreviewRow>
      <PreviewRow label="Причина обращения">{o.reason}</PreviewRow>
      {o.works.length > 0 && (
        <div className="mt-3 text-sm">
          <div className="mb-1 text-slate-500">Работы ({o.works.length})</div>
          <ul className="list-inside list-disc">
            {o.works.slice(0, 8).map((w) => (
              <li key={w.id}>{w.name}</li>
            ))}
            {o.works.length > 8 && <li className="list-none text-slate-500">и ещё {o.works.length - 8}</li>}
          </ul>
        </div>
      )}
      {o.items.length > 0 && <PreviewRow label="Товары и материалы">{o.items.length} поз.</PreviewRow>}
      <div className="mt-3">
        <PreviewRow label="Работы">{formatRub(o.totals.works)}</PreviewRow>
        <PreviewRow label="Товары">{formatRub(o.totals.items)}</PreviewRow>
        <PreviewRow label="Итого">
          <b>{formatRub(o.totals.total)}</b>
        </PreviewRow>
        <PreviewRow label="Оплачено">{formatRub(o.totals.paid)}</PreviewRow>
        <PreviewRow label="Долг">{o.totals.due !== 0 ? <span className={o.totals.due > 0 ? "text-red-600" : ""}>{formatRub(o.totals.due)}</span> : "нет"}</PreviewRow>
      </div>
    </>
  );
}

/** Панель просмотра по клику на строку: загружается отдельно, список не пересчитывается. */
async function loadPreview(query: OrderQuery, id: string) {
  "use server";
  const s = await previewSession("orders");
  return s ? <Preview companyId={s.companyId} id={id} query={query} /> : null;
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await requireSession();
  const params = await searchParams;
  const query = parseListQuery(params, { sorts: ORDER_SORTS, sort: "number", filters: ORDER_FILTERS });
  const now = new Date();
  const [list, employees] = await Promise.all([
    getCompany(s.companyId).then((c) => searchOrders(s.companyId, query, c.utcOffset, now)),
    listEmployees(s.companyId, "MANAGER"),
  ]);
  const { f } = query;
  const remover = can(s.perms, "orders", "FULL");
  return (
    <div className="flex flex-col gap-4">
      {params.created === "1" && <CloseCreatedOrderTab />}
      <PageTitle actions={
        <Link href="/app/orders/new" className="silver-primary rounded-lg px-4 py-2.5 text-sm font-semibold print:hidden">
          Новый заказ-наряд
        </Link>
      }>
        Заказ-наряды
      </PageTitle>
      <PreviewPane
        load={loadPreview.bind(null, query)}
        selected={query.preview}
        panel={
          query.preview ? (
            <Preview companyId={s.companyId} id={query.preview} query={query} />
          ) : (
            <p className="text-sm text-slate-500">Нажмите на заказ-наряд в списке, чтобы увидеть его кратко. Двойной клик откроет наряд.</p>
          )
        }
        list={
          <>
            <LiveForm action={PATH} className="mb-3 grid gap-2 silver-card rounded-xl border p-3">
              <input type="hidden" name="sort" value={query.sort} />
              <input type="hidden" name="dir" value={query.dir} />
              <div className="grid gap-2 sm:grid-cols-[minmax(9rem,11rem)_minmax(9rem,11rem)_minmax(0,1fr)]">
                <Field label="Дата с"><Input type="date" name="from" defaultValue={query.from} /></Field>
                <Field label="Дата по"><Input type="date" name="to" defaultValue={query.to} /></Field>
                <Field label="Поиск">
                  <Input name="q" defaultValue={query.q} placeholder="VIN, госномер, марка, модель, клиент или телефон" />
                </Field>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <FilterSelect name="debt" label="Задолженность" value={f.debt}
                  options={[{ value: "1", label: "Есть задолженность" }, { value: "0", label: "Без задолженности" }]} />
                <FilterSelect name="status" label="Статус" value={f.status}
                  options={Object.entries(ORDER_PROGRESS).filter(([value]) => value !== "APPROVAL").map(([value, label]) => ({ value, label }))} />
                <FilterSelect name="manager" label="Ответственный" value={f.manager}
                  options={[...employees.map((e) => ({ value: e.id, label: e.name })), { value: "none", label: "Не указан" }]} />
                <Select name="per" defaultValue={query.per} aria-label="Строк на странице">
                  {PER_PAGE.map((per) => <option key={per} value={per}>{per} строк</option>)}
                </Select>
                <button className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50">Найти</button>
                <Link href={PATH} scroll={false} className="px-2 py-1.5 text-sm text-blue-700 hover:underline">Сбросить</Link>
              </div>
            </LiveForm>
            <div className="silver-card overflow-x-auto rounded-xl border">
              <table className="w-full text-sm">
                <thead className="silver-panel-heading">
                  <tr className="border-b">
                    <SortTh path={PATH} query={query} sort="number">
                      Номер
                    </SortTh>
                    <SortTh path={PATH} query={query} sort="date">
                      Дата
                    </SortTh>
                    <SortTh path={PATH} query={query} sort="client">
                      Клиент
                    </SortTh>
                    <th className={th}>Автомобиль</th>
                    <th className={th}>Статус</th>
                    <SortTh path={PATH} query={query} sort="total" right>
                      Сумма
                    </SortTh>
                    <SortTh path={PATH} query={query} sort="due" right>
                      Долг
                    </SortTh>
                    <th className={`${th} text-right`}>Действия</th>
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((o) => (
                    <ListRow key={o.id} previewHref={listHref(PATH, query, { preview: o.id })} openHref={`/app/orders/${o.id}`} selected={query.preview === o.id}>
                      <td className={td}>
                        <span className="font-semibold text-slate-900">
                          {orderNo(o.number, o.numberPrefix, s.documentFormat)}
                        </span>
                      </td>
                      <td className={td}>{formatDate(o.acceptedAt)}</td>
                      <td className={td}>{o.client.name}</td>
                      <td className={td}>{o.vehicle ? vehicleTitle(o.vehicle) : ""}</td>
                      <td className={td}>
                        <OrderProgressBadge source={{ status: o.status, appointments: o.appointments }} renderedAt={now.valueOf()} />
                      </td>
                      <td className={`${td} text-right whitespace-nowrap`}>{formatRub(o.totals.total)}</td>
                      <td className={`${td} text-right whitespace-nowrap ${o.totals.due > 0 ? "text-red-600" : ""}`}>
                        {o.totals.due !== 0 ? formatRub(o.totals.due) : ""}
                      </td>
                      <td className={`${td} py-1.5`}>
                        <div className="flex items-center justify-end gap-1.5">
                          <IconLink small newTab icon="print" label="Печать" href={`/app/orders/${o.id}/print`} />
                          {remover && (
                            <TrashButton
                              small
                              icon
                              action={trashDocAction.bind(null, "ORDER", o.id, PATH)}
                              disabled={o.status === "POSTED"}
                              title={o.status === "POSTED" ? "Проведённый наряд: сначала отмените проведение" : "Удалить в корзину"}
                            />
                          )}
                        </div>
                      </td>
                    </ListRow>
                  ))}
                  {list.rows.length === 0 && (
                    <tr>
                      <td colSpan={8} className={`${td} text-slate-500`}>
                        Заказ-нарядов не найдено
                      </td>
                    </tr>
                  )}
                </tbody>
                {list.total > 0 && (
                  <tfoot>
                    <tr className="border-t font-medium">
                      <td className={td} colSpan={5}>
                        Итого по отбору
                      </td>
                      <td className={`${td} text-right whitespace-nowrap`}>{formatRub(list.sums.total)}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>{list.sums.due !== 0 ? formatRub(list.sums.due) : ""}</td>
                      <td className={td} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            <Pager path={PATH} query={query} total={list.total} page={list.page} pages={list.pages} />
          </>
        }
      />
    </div>
  );
}
