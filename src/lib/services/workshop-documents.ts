import { createHash } from "node:crypto";
import { Prisma, type DocKind, type StockMoveKind } from "@prisma/client";
import { documentCounters } from "../counters";
import { prisma } from "../db";
import { OFFLINE_READ_ONLY_MESSAGE, UserError } from "../errors";
import { calendarDay } from "../format";
import { lockReserve } from "./offline-reserve";

export const WORKSHOP_DOCUMENTS_PATH = "/app/developer/documents";

type DocumentSpec = {
  label: string;
  model: keyof Prisma.TransactionClient;
  date: string;
  dateLabel: string;
  stock?: StockMoveKind;
  attachment?: DocKind;
};

// Dependent documents are removed before their parents.
export const WORKSHOP_DOCUMENTS = {
  PAYMENT: { label: "Оплаты заказ-нарядов", model: "payment", date: "paidAt", dateLabel: "Дата оплаты" },
  CASH: { label: "Деньги (касса и счета, включая оплаты поставщикам и по реализациям)", model: "cashOperation", date: "date", dateLabel: "Дата операции" },
  PARTS: { label: "Требования на склад", model: "partsRequest", date: "createdAt", dateLabel: "Дата создания" },
  ORDER: { label: "Заказ-наряды (ЗН)", model: "workOrder", date: "acceptedAt", dateLabel: "Дата приёмки", stock: "ORDER", attachment: "ORDER" },
  RECEIPT: { label: "Приходные накладные", model: "receipt", date: "date", dateLabel: "Дата прихода", stock: "RECEIPT", attachment: "RECEIPT" },
  SALE: { label: "Реализации", model: "sale", date: "date", dateLabel: "Дата документа", stock: "SALE" },
  WRITE_OFF: { label: "Списания", model: "writeOff", date: "date", dateLabel: "Дата документа", stock: "WRITE_OFF" },
  INVENTORY: { label: "Инвентаризации", model: "inventory", date: "date", dateLabel: "Дата документа", stock: "INVENTORY" },
  SUPPLIER_ORDER: { label: "Заказы поставщикам", model: "supplierOrder", date: "createdAt", dateLabel: "Дата создания" },
  ESTIMATE: { label: "Калькуляции", model: "estimate", date: "createdAt", dateLabel: "Дата создания", attachment: "ESTIMATE" },
  APPOINTMENT: { label: "Записи на сервис", model: "appointment", date: "startAt", dateLabel: "Начало записи" },
  RECOMMENDATION: { label: "Рекомендации по ТС", model: "recommendationDocument", date: "createdAt", dateLabel: "Дата создания" },
  PAYROLL: { label: "Премии и удержания", model: "payrollEntry", date: "date", dateLabel: "Дата начисления" },
} satisfies Record<string, DocumentSpec>;

type Kind = keyof typeof WORKSHOP_DOCUMENTS;
export const WORKSHOP_DOCUMENT_KINDS = Object.keys(WORKSHOP_DOCUMENTS) as Kind[];
type Filter = { companyId: string; kinds: string[]; from: string; to: string };
type Scope = { companyId: string; [date: string]: string | Prisma.DateTimeFilter };
type Tx = Prisma.TransactionClient;
type DocumentDelegate = {
  findFirst(args: { where: { companyId: string; NOT?: Record<string, Prisma.DateTimeFilter | string> }; select: { id: true } }): Promise<{ id: string } | null>;
  findMany(args: { where: Scope; select: { id: true }; orderBy: { id: "asc" } }): Promise<{ id: string }[]>;
  deleteMany(args: { where: Scope }): Promise<{ count: number }>;
};

function scopeFor(filter: Filter) {
  const { companyId, from, to } = filter;
  const gte = from ? calendarDay(from) : null;
  const lt = to ? calendarDay(to, true) : null;
  if ((from && !gte) || (to && !lt)) throw new UserError("Проверьте даты периода");
  if (gte && lt && gte >= lt) throw new UserError("Дата «по» должна быть не раньше даты «с»");
  if (!filter.kinds.length || filter.kinds.some((kind) => !Object.hasOwn(WORKSHOP_DOCUMENTS, kind))) {
    throw new UserError("Выберите виды документов");
  }

  return (kind: Kind): Scope | undefined => filter.kinds.includes(kind) ? {
    companyId,
    ...(gte || lt ? { [WORKSHOP_DOCUMENTS[kind].date]: { gte: gte ?? undefined, lt: lt ?? undefined } } : {}),
  } : undefined;
}

// Период или выбор отдельных видов тоже могут охватывать все документы СТО.
async function coversAllDocuments(tx: Tx, filter: Filter, scope: ReturnType<typeof scopeFor>) {
  for (const kind of WORKSHOP_DOCUMENT_KINDS) {
    const selected = scope(kind);
    if (selected && !filter.from && !filter.to) continue;
    const { model: name, date } = WORKSHOP_DOCUMENTS[kind];
    const model = tx[name] as unknown as DocumentDelegate;
    const remaining = await model.findFirst({
      where: { companyId: filter.companyId, NOT: selected ? { [date]: selected[date] } : undefined }, select: { id: true },
    });
    if (remaining) return false;
  }
  return true;
}

async function deletionPlan(tx: Tx, filter: Filter) {
  const scope = scopeFor(filter);
  const workshop = await tx.company.findUnique({
    where: { id: filter.companyId }, select: { name: true, platformBlockedAt: true },
  });
  if (!workshop) throw new UserError("СТО не найдена");

  const documents = await Promise.all(WORKSHOP_DOCUMENT_KINDS.flatMap((kind) => {
    const where = scope(kind);
    if (!where) return [];
    const spec: DocumentSpec = WORKSHOP_DOCUMENTS[kind];
    const model = tx[spec.model] as unknown as DocumentDelegate;
    return [model.findMany({ where, select: { id: true }, orderBy: { id: "asc" } })
      .then((rows) => ({ kind, spec, model, where, ids: rows.map(({ id }) => id) }))];
  }));

  const order = scope("ORDER");
  const receipt = scope("RECEIPT");
  const sale = scope("SALE");
  const payment = scope("PAYMENT");
  const cash = scope("CASH");
  const parts = scope("PARTS");
  const cashParents: Prisma.CashOperationWhereInput[] = [
    ...(receipt ? [{ receipt }] : []),
    ...(sale ? [{ sale }] : []),
  ];
  const [unselectedPayments, unselectedCash, unselectedParts, issuedParts] = await Promise.all([
    order ? tx.payment.count({ where: { order, NOT: payment } }) : 0,
    cashParents.length ? tx.cashOperation.count({ where: { OR: cashParents, NOT: cash } }) : 0,
    order ? tx.partsRequest.count({ where: { order, NOT: parts } }) : 0,
    parts ? tx.partsRequest.count({ where: { ...parts, status: "ISSUED", NOT: order ? { order } : undefined } }) : 0,
  ]);
  const blockers: string[] = [];
  if (workshop.platformBlockedAt) blockers.push("СТО заблокирована. Разблокируйте её в разделе «Управление СТО».");
  if (unselectedPayments) blockers.push(`Оплаты ЗН вне отбора: ${unselectedPayments}. Включите «Оплаты заказ-нарядов» и проверьте период.`);
  if (unselectedCash) blockers.push(`Связанные денежные операции вне отбора: ${unselectedCash}. Включите «Деньги» и проверьте период.`);
  if (unselectedParts) blockers.push(`Требования на склад вне отбора: ${unselectedParts}. Включите «Требования на склад» и проверьте период.`);
  if (issuedParts) blockers.push(`Выданные требования без выбранного ЗН: ${issuedParts}. Включите связанные заказ-наряды.`);

  const rows = documents.map(({ kind, spec, ids }) => ({ kind, label: spec.label, count: ids.length }));
  const total = rows.reduce((sum, { count }) => sum + count, 0);
  const resetNumbers = total > 0 && !blockers.length && await coversAllDocuments(tx, filter, scope);
  const digest = createHash("sha256").update(JSON.stringify([
    filter.companyId, filter.from, filter.to, resetNumbers, documents.map(({ kind, ids }) => [kind, ids]),
  ])).digest("hex");

  return { documents, receipt, summary: { workshopName: workshop.name, rows, total, digest, blockers, resetNumbers } };
}

export async function previewWorkshopDocuments(filter: Filter) {
  return prisma.$transaction(async (tx) => (await deletionPlan(tx, filter)).summary, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 60_000,
  });
}

export async function deleteWorkshopDocuments(filter: Filter, digest: string) {
  try {
    return await prisma.$transaction(async (tx) => {
      const { companyId } = filter;
      await lockReserve(tx, companyId);
      const { documents, receipt, summary } = await deletionPlan(tx, filter);
      if (summary.digest !== digest) throw new UserError("Список документов изменился. Повторите предварительный просмотр.");
      if (summary.blockers.length) throw new UserError(summary.blockers[0]);
      if (!summary.total) throw new UserError("По выбранным условиям нет документов");

      // Use the ordinary server write guard even for a platform administrator.
      await tx.$queryRaw`SELECT offline_assert_cloud_writable(${companyId})::text`;

      if (receipt) {
        await tx.supplierOrder.updateMany({
          where: { companyId, status: "RECEIVED", receipt },
          data: { status: "SENT" },
        });
      }

      for (const { spec, model, where, ids } of documents) {
        if (!ids.length) continue;
        const isOrder = spec.model === "workOrder";
        if (spec.stock || spec.attachment || isOrder) {
          for (let start = 0; start < ids.length; start += 1000) {
            const docId = { in: ids.slice(start, start + 1000) };
            if (spec.stock) await tx.stockMove.deleteMany({ where: { companyId, kind: isOrder ? { in: ["ORDER", "ISSUE", "RETURN", "PRODUCTION_CLOSE"] } : spec.stock, docId } });
            if (spec.attachment) await tx.attachment.deleteMany({ where: { companyId, docKind: spec.attachment, docId } });
            if (isOrder) {
              await tx.recommendation.updateMany({ where: { companyId, doneOrderId: docId }, data: { doneOrderId: null } });
            }
          }
        }
        const { count } = await model.deleteMany({ where });
        if (count !== ids.length) throw new UserError("Список документов изменился. Повторите предварительный просмотр.");
      }
      if (summary.resetNumbers) {
        await tx.counter.deleteMany({ where: { companyId, key: { in: Object.values(documentCounters) } } });
        await tx.company.update({ where: { id: companyId }, data: { documentNumberWidth: 5 } });
      }
      return summary.total;
    }, { timeout: 60_000 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new UserError("Документы сейчас обновляются. Повторите предварительный просмотр.");
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.message.includes("STO_OFFLINE_READ_ONLY")) {
      throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
    }
    throw error;
  }
}
