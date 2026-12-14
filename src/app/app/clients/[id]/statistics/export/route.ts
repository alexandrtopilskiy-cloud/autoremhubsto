import ExcelJS from "exceljs";
import { currentSession } from "@/lib/auth";
import { NotFoundError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { CLIENT_STAT_COLUMNS, STAT_MONEY, clientStatColumns, clientStatistics, statisticCells, statisticTotals } from "@/lib/services/client-statistics";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return new Response("Нужно войти", { status: 401 });
  if (!can(session.perms, "clients") || !can(session.perms, "orders")) return new Response("Недостаточно прав", { status: 403 });
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const report = await clientStatistics(session.companyId, id, {
    from: query.get("from") ?? "", to: query.get("to") ?? "", vehicleIds: query.getAll("vehicle"),
  }).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!report) return new Response("Клиент не найден", { status: 404 });
  if (report.error) return new Response(report.error, { status: 400 });

  const columns = await clientStatColumns(session.companyId, session.userId);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Статистика", { views: [{ state: "frozen", ySplit: 3 }] });
  sheet.addRow([report.client.name]);
  sheet.addRow([query.get("from") || query.get("to") ? `${query.get("from") || "Начало обслуживания"} — ${query.get("to") || "Настоящее время"}` : "За весь период обслуживания"]);
  sheet.addRow(columns.map((key) => CLIENT_STAT_COLUMNS[key])).font = { bold: true };
  const money = new Set<string>(STAT_MONEY);
  const now = new Date();
  for (const order of report.rows) {
    const cells = statisticCells(order, now, session.documentFormat);
    sheet.addRow(columns.map((key) => money.has(key) ? Number(cells[key]) / 100 : cells[key]));
  }
  const sums = statisticTotals(columns, report.sums);
  if (!sums.includes("ИТОГО")) sheet.addRow(["ИТОГО"]).font = { bold: true };
  sheet.addRow(sums.map((n) => typeof n === "number" ? n / 100 : n)).font = { bold: true };
  columns.forEach((key, index) => {
    const column = sheet.getColumn(index + 1);
    column.width = Math.max(17, CLIENT_STAT_COLUMNS[key].length + 4);
    if (money.has(key)) column.numFmt = "#,##0.00";
  });
  return new Response(new Uint8Array(await book.xlsx.writeBuffer()), { headers: {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": 'attachment; filename="client-statistics.xlsx"',
    "Cache-Control": "no-store",
  } });
}
