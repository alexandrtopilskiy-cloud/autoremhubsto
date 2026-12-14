import Link from "next/link";
import { ActionForm, Submit } from "@/components/form";
import { Card, td, th } from "@/components/ui";
import { type DocumentFormat, vehicleTitle } from "@/lib/format";
import { formatRub } from "@/lib/money";
import { CLIENT_STAT_COLUMNS, clientStatColumns, clientStatistics, statisticCells, statisticTotals, STAT_MONEY, statisticsFilters, type ClientStatColumn } from "@/lib/services/client-statistics";
import { OrderProgressBadge } from "../../orders/order-progress-badge";
import { saveClientStatColumnsAction } from "../actions";
import { ClientStatisticsFilters } from "./statistics-filters";

type Params = Record<string, string | string[] | undefined>;
export const firstParam = (value: Params[string]) => Array.isArray(value) ? value[0] ?? "" : value ?? "";

export async function ClientStatistics({ companyId, userId, clientId, vehicles, params, documentFormat }: {
  companyId: string; userId: string; clientId: string; documentFormat: DocumentFormat;
  vehicles: { id: string; make: string; model: string; year: number | null; plate: string | null }[];
  params: Params;
}) {
  const path = `/app/clients/${clientId}`;
  const { from, to, vehicleIds } = statisticsFilters(params);
  const parsedPage = Number(firstParam(params.page));
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const [report, selected] = await Promise.all([
    clientStatistics(companyId, clientId, { from, to, vehicleIds, page }),
    clientStatColumns(companyId, userId),
  ]);
  const qs = new URLSearchParams({ tab: "statistics" });
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  for (const id of vehicleIds) qs.append("vehicle", id);
  const pageHref = (number: number) => `${path}?${qs}&page=${number}`;

  const totals = statisticTotals(selected, report.sums);
  const now = new Date();
  const money = new Set<ClientStatColumn>(STAT_MONEY);
  return (
    <div className="space-y-3">
      <Card title="Статистика по клиенту" actions={!report.error && (
        <div className="flex flex-wrap gap-2 text-sm">
          <a href={`${path}/statistics/export?${qs}`} className="rounded border border-slate-300 px-3 py-1.5 hover:bg-slate-50">Выгрузить в Excel</a>
          <Link href={`${path}/statistics/print?${qs}`} target="_blank" className="rounded border border-slate-300 px-3 py-1.5 hover:bg-slate-50">Печать</Link>
        </div>
      )}>
        <ClientStatisticsFilters key={qs.toString()} path={path} from={from} to={to} selected={vehicleIds}
          vehicles={vehicles.map((vehicle) => ({ id: vehicle.id, label: vehicleTitle(vehicle) }))} />
        <div className="mt-3 flex flex-wrap gap-3 text-sm text-slate-500">
          <span>{!from && !to ? "Весь период обслуживания" : "Период по дате приёмки"}</span>
          <span>{vehicleIds.length ? `Выбрано автомобилей: ${vehicleIds.length}` : "Все автомобили"}</span>
          {(from || to || vehicleIds.length > 0) && <Link href={`${path}?tab=statistics`} scroll={false} className="text-blue-700 hover:underline">Сбросить фильтры</Link>}
        </div>
        {report.error && <p role="alert" className="mt-2 text-sm text-red-700">{report.error}</p>}
      </Card>
      <Card>
        <details className="mb-3 w-fit rounded-md border border-slate-300 bg-white text-sm">
          <summary className="cursor-pointer px-3 py-2 font-medium hover:bg-slate-50">Настроить столбцы</summary>
          <ActionForm key={selected.join(",")} action={saveClientStatColumnsAction.bind(null, clientId)} className="space-y-3 border-t border-slate-200 p-3">
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
              {(Object.keys(CLIENT_STAT_COLUMNS) as ClientStatColumn[]).map((key) => (
                <label key={key} className="flex items-center gap-2">
                  <input type="checkbox" name="column" value={key} defaultChecked={selected.includes(key)} className="accent-blue-600" />
                  {CLIENT_STAT_COLUMNS[key]}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Submit>Сохранить столбцы</Submit>
              <button type="submit" name="reset" value="1" className="rounded-md border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50">Столбцы по умолчанию</button>
            </div>
          </ActionForm>
        </details>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr>{selected.map((key) => <th key={key} scope="col" className={th}>{CLIENT_STAT_COLUMNS[key]}</th>)}</tr>
            </thead>
            <tbody>
              {report.rows.map((order) => {
                const cells = statisticCells(order, now, documentFormat);
                return <tr key={order.id} className="border-b border-slate-100 last:border-0">
                  {selected.map((key) => (
                    <td key={key} className={td}>{key === "order"
                      ? <Link href={`/app/orders/${order.id}`} className="whitespace-nowrap text-blue-700 hover:underline">{cells.order}</Link>
                      : key === "status" ? <OrderProgressBadge source={order} renderedAt={now.valueOf()} />
                        : money.has(key) ? formatRub(Number(cells[key])) : cells[key] ?? "—"}</td>
                  ))}
                </tr>;
              })}
              {!report.rows.length && <tr><td colSpan={selected.length} className={`${td} text-slate-500`}>
                {report.error ? "Уточните период отчёта" : "Заказ-нарядов по выбранным условиям нет"}
              </td></tr>}
            </tbody>
            {!report.error && <tfoot className="border-t bg-slate-50 font-semibold">
              {!totals.includes("ИТОГО") && <tr><th colSpan={selected.length} className={th}>ИТОГО</th></tr>}
              <tr>{totals.map((value, i) => <td key={selected[i]} className={td}>
                {typeof value === "number" ? formatRub(value) : value}
              </td>)}</tr>
            </tfoot>}
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-slate-500">
          <span>Заказ-нарядов: {report.total}</span>
          {report.pages > 1 && <>
            {report.page > 1 && <Link href={pageHref(report.page - 1)} scroll={false} className="text-blue-700 hover:underline">Предыдущая</Link>}
            <span>Страница {report.page} из {report.pages}</span>
            {report.page < report.pages && <Link href={pageHref(report.page + 1)} scroll={false} className="text-blue-700 hover:underline">Следующая</Link>}
          </>}
        </div>
      </Card>
    </div>
  );
}
