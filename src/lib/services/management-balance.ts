import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { executorReward, managerAllocations } from "../pay-scheme";
import { materialState, movementValue, productionState } from "./material-ledger";
import { moveKindLabel, receiptTotal } from "./stock";
import { totalsOf } from "./orders";
import { saleTotals } from "./warehouse";
import type { Period, ReportTable, Row } from "./reports";

const sum = <T>(rows: T[], val: (r: T) => number) => rows.reduce((s, r) => s + val(r), 0);
const amountColumns = [{ key: "name", label: "Показатель" }, { key: "amount", label: "Сумма", kind: "money" as const }];
function table(title: string, rows: { name: string; amount: number }[]): ReportTable {
  return { title, columns: amountColumns, rows };
}

/** Operational assets/liabilities, not a statutory balance sheet. Advances are separate
 * from receivables/payables; cash transfers are naturally net zero in a consolidated view. */
export async function managementBalance(companyId: string, at: Date): Promise<ReportTable[]> {
  return prisma.$transaction(async tx => {
    const [stock, production, boxes, orderPayments, ops, orders, sales, receipts, employees, payrollEntries, orderMoves] = await Promise.all([
      materialState(tx, companyId, undefined, at),
      productionState(tx, companyId, undefined, at),
      tx.cashbox.findMany({ where: { companyId }, orderBy: { name: "asc" } }),
      tx.payment.findMany({ where: { companyId, paidAt: { lt: at } } }),
      tx.cashOperation.findMany({ where: { companyId, date: { lt: at } } }),
      tx.workOrder.findMany({ where: { companyId, status: "POSTED", closedAt: { lt: at } },
        include: { works: { include: { executor: true, manager: true, work: { select: { executorPercent: true } } } },
          items: { include: { manager: true } }, manager: true, payments: { where: { paidAt: { lt: at } } } } }),
      tx.sale.findMany({ where: { companyId, status: "POSTED", date: { lt: at } },
        include: { lines: true, payments: { where: { date: { lt: at } } } } }),
      tx.receipt.findMany({ where: { companyId, status: "POSTED", date: { lt: at } }, include: { lines: true } }),
      tx.employee.findMany({ where: { companyId }, select: { id: true, name: true } }),
      tx.payrollEntry.findMany({ where: { companyId, date: { lt: at } } }),
      tx.stockMove.findMany({ where: { companyId, kind: "ORDER", date: { lt: at } } }),
    ]);
    const cashRows = boxes.map(b => ({ name: b.name, amount: sum(orderPayments.filter(p => p.cashboxId === b.id), p => p.amount) +
      sum(ops.filter(p => p.cashboxId === b.id), p => p.amount) }));
    const unassigned = sum(orderPayments.filter(p => !p.cashboxId), p => p.amount);
    if (unassigned) cashRows.push({ name: "Оплаты без назначенной кассы (требуют сверки)", amount: unassigned });
    const money = sum(cashRows, r => r.amount);
    const warehouse = sum([...stock.values()], r => Number(r.value));
    const wip = sum(production, r => Number(r.value));
    const orderDue = orders.map(o => totalsOf(o).due);
    const saleDue = sales.map(s => saleTotals(s).due);
    const dues = [...orderDue, ...saleDue];
    const clientDebt = sum(dues, n => Math.max(n, 0));
    const postedOrderIds = new Set(orders.map(o => o.id));
    const postedSaleIds = new Set(sales.map(s => s.id));
    const clientAdvances = sum(dues, n => Math.max(-n, 0)) +
      sum(orderPayments.filter(p => !postedOrderIds.has(p.orderId)), p => p.amount) +
      sum(ops.filter(p => p.saleId && !postedSaleIds.has(p.saleId)), p => p.amount);

    const supplierAmounts = new Map<string, number>();
    const accrue = (id: string, amount: number) => supplierAmounts.set(id, (supplierAmounts.get(id) ?? 0) + amount);
    for (const r of receipts) accrue(r.supplierId ?? "", receiptTotal(r.lines));
    for (const op of ops) if (op.supplierId) accrue(op.supplierId, op.amount);
    const supplierDebt = sum([...supplierAmounts.values()], n => Math.max(n, 0));
    const supplierAdvances = sum([...supplierAmounts.values()], n => Math.max(-n, 0));

    const unitCosts = new Map<string, Map<string, { qty: number; value: number }>>();
    for (const m of orderMoves) {
      const byProduct = unitCosts.get(m.docId) ?? new Map();
      const last = byProduct.get(m.productId) ?? { qty: 0, value: 0 };
      byProduct.set(m.productId, { qty: last.qty - Number(m.qty), value: last.value - Number(movementValue(m)) });
      unitCosts.set(m.docId, byProduct);
    }
    const rewards = new Map<string, number>();
    const reward = (id: string, amount: number) => rewards.set(id, (rewards.get(id) ?? 0) + amount);
    for (const o of orders) {
      const paid = totalsOf(o).due <= 0;
      for (const w of o.works) if (w.executor && (!w.executor.paidOnly || paid)) reward(w.executor.id, executorReward(w, w.executor).reward);
      const costs = new Map([...(unitCosts.get(o.id) ?? new Map<string, { qty: number; value: number }>())].map(([id, s]) => [id, s.qty ? s.value / s.qty : 0]));
      for (const a of managerAllocations(o, costs)) if (a.manager && (!a.manager.paidOnly || paid)) reward(a.manager.id, a.reward);
    }
    for (const e of payrollEntries) reward(e.employeeId, e.kind === "BONUS" ? e.amount : -e.amount);
    const salaries = employees.map(e => {
      const accrued = rewards.get(e.id) ?? 0;
      const paid = -sum(ops.filter(o => o.employeeId === e.id), o => o.amount);
      return { name: e.name, accrued, paid, due: accrued - paid };
    });
    const salaryDebt = sum(salaries, r => Math.max(r.due, 0));
    const salaryAdvance = sum(salaries, r => Math.max(-r.due, 0));
    const assets = money + warehouse + wip + clientDebt + supplierAdvances + salaryAdvance;
    const liabilities = supplierDebt + clientAdvances + salaryDebt;

    return [
      table("Операционный баланс (не бухгалтерская отчётность)", [
        { name: "Деньги", amount: money }, { name: "Товар на складе", amount: warehouse },
        { name: "Товар в производстве", amount: wip }, { name: "Долги клиентов", amount: clientDebt },
        { name: "Авансы поставщикам", amount: supplierAdvances }, { name: "Авансы сотрудникам", amount: salaryAdvance },
        { name: "Всего учтённых активов", amount: assets },
        { name: "Долги поставщикам", amount: supplierDebt }, { name: "Авансы клиентов", amount: clientAdvances },
        { name: "Долги сотрудникам", amount: salaryDebt }, { name: "Всего учтённых обязательств", amount: liabilities },
        { name: "Чистая учётная позиция", amount: assets - liabilities },
      ]),
      table("Деньги по кассам и счетам", [...cashRows, { name: "Итого", amount: money }]),
      table("Расчёты", [
        { name: "Приход от поставщиков", amount: sum(receipts, r => receiptTotal(r.lines)) },
        { name: "Оплачено поставщикам", amount: -sum(ops.filter(o => o.supplierId), o => o.amount) },
        { name: "Выручка проведённых документов", amount: sum(orders, o => totalsOf(o).total) + sum(sales, s => saleTotals(s).total) },
        { name: "Себестоимость заказ-нарядов", amount: -sum(orderMoves, m => Number(movementValue(m))) },
        { name: "Себестоимость реализаций", amount: -sum(await tx.stockMove.findMany({ where: { companyId, kind: "SALE", date: { lt: at } } }), m => Number(movementValue(m))) },
        { name: "Начислено сотрудникам", amount: sum(salaries, s => s.accrued) },
        { name: "Выплачено сотрудникам", amount: sum(salaries, s => s.paid) },
      ]),
    ];
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 });
}

export async function materialMovements(companyId: string, p: Period): Promise<ReportTable[]> {
  return prisma.$transaction(async tx => {
    const [opening, closing, moves, wipBefore, wipAfter] = await Promise.all([
      materialState(tx, companyId, undefined, p.from), materialState(tx, companyId, undefined, p.to),
      tx.stockMove.findMany({ where: { companyId, date: { gte: p.from, lt: p.to } },
        include: { product: { select: { name: true, article: true, unit: true } } }, orderBy: [{ date: "asc" }, { id: "asc" }] }),
      productionState(tx, companyId, undefined, p.from), productionState(tx, companyId, undefined, p.to),
    ]);
    const value = (m: typeof moves[number]) => Number(movementValue(m));
    const byKind = (kind: typeof moves[number]["kind"]) => sum(moves.filter(m => m.kind === kind), value);
    const start = sum([...opening.values()], x => Number(x.value));
    const end = sum([...closing.values()], x => Number(x.value));
    const inProduction = sum(wipBefore, x => Number(x.value));
    const outProduction = sum(wipAfter, x => Number(x.value));
    const kinds = ["RECEIPT", "ISSUE", "RETURN", "PRODUCTION_CLOSE", "ORDER", "SALE", "WRITE_OFF", "INVENTORY"] as const;
    const turnover = kinds.map(kind => ({ name: moveKindLabel(kind), amount: byKind(kind) }));
    const anomalies = [...closing].filter(([, x]) => x.qty.lt(0) || x.value.lt(0) || (x.qty.isZero() && !x.value.isZero()));
    const products = await tx.product.findMany({ where: { companyId, id: { in: anomalies.map(([id]) => id) } }, select: { id: true, name: true } });
    const names = new Map(products.map(x => [x.id, x.name]));
    const detail: Row[] = moves.map(m => ({
      date: m.date, name: m.product.name, article: m.product.article ?? "", unit: m.product.unit,
      kind: moveKindLabel(m.kind), doc: m.docId, qty: Number(m.qty), amount: value(m),
      _href: m.kind === "RECEIPT" ? `/app/stock/receipts/${m.docId}` : m.kind === "SALE" ? `/app/stock/sales/${m.docId}`
        : m.kind === "WRITE_OFF" ? `/app/stock/writeoffs/${m.docId}` : m.kind === "INVENTORY" ? `/app/stock/inventory/${m.docId}` : `/app/orders/${m.docId}`,
    }));
    return [
      table("Материальный оборот склада", [
        { name: "Остаток на начало", amount: start }, ...turnover,
        { name: "Остаток на конец", amount: end },
        { name: "Контроль (начало + движения − конец)", amount: start + sum(turnover, r => r.amount) - end },
      ]),
      table("Товар в производстве", [
        { name: "На начало", amount: inProduction }, { name: "Выдано", amount: -byKind("ISSUE") },
        { name: "Возвращено", amount: -byKind("RETURN") }, { name: "Закрыто заказ-нарядами", amount: -byKind("PRODUCTION_CLOSE") },
        { name: "На конец", amount: outProduction },
        { name: "Контроль", amount: inProduction - byKind("ISSUE") - byKind("RETURN") - byKind("PRODUCTION_CLOSE") - outProduction },
      ]),
      { title: "Движения по документам", columns: [
        { key: "date", label: "Дата", kind: "date" }, { key: "name", label: "Товар" }, { key: "article", label: "Артикул" },
        { key: "kind", label: "Операция" }, { key: "doc", label: "ID документа" }, { key: "qty", label: "Количество", kind: "qty" },
        { key: "unit", label: "Ед." }, { key: "amount", label: "Стоимость", kind: "money" },
      ], rows: detail },
      { title: "Остатки, требующие сверки", columns: [{ key: "name", label: "Товар" }, { key: "qty", label: "Количество", kind: "qty" }, { key: "amount", label: "Стоимость", kind: "money" }], 
        rows: anomalies.map(([id, x]) => ({ name: names.get(id) ?? id, qty: Number(x.qty), amount: Number(x.value), _href: `/app/catalog/products/${id}` })) },
    ];
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 });
}
