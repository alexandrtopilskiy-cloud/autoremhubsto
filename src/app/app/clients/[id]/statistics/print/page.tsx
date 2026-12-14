import { notFound } from "next/navigation";
import { PrintButton } from "@/app/app/orders/[id]/print/print-button";
import { requireSession } from "@/lib/auth";
import { NotFoundError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { formatRub } from "@/lib/money";
import { CLIENT_STAT_COLUMNS, STAT_MONEY, clientStatColumns, clientStatistics, statisticCells, statisticTotals, statisticsFilters } from "@/lib/services/client-statistics";

export default async function PrintClientStatistics({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession();
  if (!can(session.perms, "clients") || !can(session.perms, "orders")) notFound();
  const { id } = await params;
  const filters = statisticsFilters(await searchParams);
  const [report, columns] = await Promise.all([
    clientStatistics(session.companyId, id, filters).catch((error: unknown) => {
      if (error instanceof NotFoundError) notFound();
      throw error;
    }),
    clientStatColumns(session.companyId, session.userId),
  ]);
  const cell = "border border-slate-300 px-2 py-1 text-left";
  const sums = statisticTotals(columns, report.sums);
  const money = new Set<string>(STAT_MONEY);
  const now = new Date();

  return <section className="p-4 text-sm print:p-0">
    <div className="mb-3 print:hidden"><PrintButton /></div>
    <h1 className="mb-2 text-lg font-bold">Статистика · {report.client.name}</h1>
    <p className="mb-3">{filters.from || filters.to ? `${filters.from || "Начало обслуживания"} — ${filters.to || "Настоящее время"}` : "За весь период обслуживания"}</p>
    {report.error ? <p>{report.error}</p> : <table className="w-full border-collapse">
      <thead><tr>{columns.map((key) => <th key={key} className={cell}>{CLIENT_STAT_COLUMNS[key]}</th>)}</tr></thead>
      <tbody>{report.rows.map((row) => {
        const cells = statisticCells(row, now, session.documentFormat);
        return <tr key={row.id} className="break-inside-avoid">{columns.map((key) =>
          <td key={key} className={cell}>{money.has(key) ? formatRub(Number(cells[key])) : cells[key] ?? "—"}</td>,
        )}</tr>;
      })}</tbody>
      <tfoot className="font-bold">
        {!sums.includes("ИТОГО") && <tr><th colSpan={columns.length} className={cell}>ИТОГО</th></tr>}
        <tr>{sums.map((value, i) => <td key={columns[i]} className={cell}>{typeof value === "number" ? formatRub(value) : value}</td>)}</tr>
      </tfoot>
    </table>}
  </section>;
}
