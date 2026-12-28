import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { OFFLINE_READ_ONLY_MESSAGE, UserError } from "../errors";
import { lockReserve } from "./offline-reserve";

type Tx = Prisma.TransactionClient;
type Scope = Record<string, unknown>;
type Delegate = {
  findMany(args: { where: Scope; select: Record<string, true>; orderBy: Record<string, "asc">[] }): Promise<Record<string, string>[]>;
  deleteMany(args: { where: Scope }): Promise<{ count: number }>;
};
type Spec = { model: keyof Tx; group: string; where: Scope; keys: string[] };

// Explicitly scoped, child before parent. Account and authorization tables are never in this list.
export function resetSpecs(companyId: string, connectionId?: string): Spec[] {
  const company = { companyId };
  const specs: Spec[] = [];
  const add = (group: string, model: keyof Tx, where: Scope = company, keys = ["id"]) =>
    specs.push({ model, group, where, keys });

  const arh = "Интеграция АвтоРемХаб";
  add(arh, "arhProductionReceipt", company, ["companyId", "reservationId", "commandId"]);
  add(arh, "arhProduction", company, ["companyId", "reservationId"]);
  add(arh, "arhReservationCommand", company, ["companyId", "connectionId", "commandId"]);
  add(arh, "arhReservationSegment", company, ["companyId", "reservationId", "operationId"]);
  add(arh, "arhReservation");
  add(arh, "arhWorkMapping", company, ["companyId", "remoteWorkTypeId"]);
  add(arh, "arhWorkGroupMapping", company, ["companyId", "remoteGroupCode", "remoteGroupName"]);
  add(arh, "workplaceCapability", company, ["companyId", "workplaceId", "workGroupId"]);
  add(arh, "arhPairingCode");
  if (connectionId) add(arh, "arhRevocationOutbox", { connectionId }, ["connectionId"]);
  add(arh, "arhConnection");

  const diag = "Диагностика, отчёты и оборудование";
  add(diag, "diagnosticMailIssue", { mailbox: company });
  add(diag, "diagnosticMailSource", { mailbox: company });
  add(diag, "diagnosticMailbox");
  add(diag, "diagnosticInbox");
  add(diag, "vehicleDocument");
  add(diag, "equipmentCommand", { equipmentOrder: company });
  add(diag, "equipmentResult", { equipmentOrder: company });
  add(diag, "equipmentOrder");
  add(diag, "equipmentDevice");

  const docs = "Документы, запись, склад и деньги";
  add(docs, "payment");
  add(docs, "cashOperation");
  add(docs, "partsRequestLine", { request: company });
  add(docs, "partsRequest");
  add(docs, "appointment");
  add(docs, "recommendationLine", { document: company });
  add(docs, "recommendationDocument");
  add(docs, "recommendation");
  add(docs, "estimateLine", { estimate: company });
  add(docs, "estimate");
  add(docs, "inspection", { order: company });
  add(docs, "workOrderWork", { order: company });
  add(docs, "workOrderItem", { order: company });
  add(docs, "workOrder");
  add(docs, "receiptLine", { receipt: company });
  add(docs, "receipt");
  add(docs, "saleLine", { sale: company });
  add(docs, "sale");
  add(docs, "writeOffLine", { writeOff: company });
  add(docs, "writeOff");
  add(docs, "inventoryLine", { inventory: company });
  add(docs, "inventory");
  add(docs, "supplierOrderLine", { order: company });
  add(docs, "supplierOrder");
  add(docs, "payrollEntry");
  add(docs, "stockMove");
  add(docs, "attachment");
  add(docs, "trashItem");
  add(docs, "counter", company, ["companyId", "key"]);

  const catalog = "Клиенты, автомобили, персонал и справочники";
  add(catalog, "vehicle");
  add(catalog, "clientContact", { client: company });
  add(catalog, "clientBankAccount", { client: company });
  add(catalog, "client");
  add(catalog, "carModification");
  add(catalog, "employee");
  add(catalog, "work");
  add(catalog, "workGroup");
  add(catalog, "productPrice", { product: company }, ["productId", "categoryId"]);
  add(catalog, "product");
  add(catalog, "productGroup");
  add(catalog, "priceCategory");
  add(catalog, "supplier");
  add(catalog, "cashbox");
  add(catalog, "cashCategory");
  add(catalog, "workplace");
  add(catalog, "organization");
  add(catalog, "dictionaryItem");

  const settings = "Настройки и локальные привязки";
  add(settings, "clientStatsPreference", { membership: company }, ["membershipId"]);
  add(settings, "integration");
  add(settings, "offlineDesktopSync", company, ["companyId"]);
  add(settings, "offlineWorkstation", company, ["companyId"]);
  add(settings, "offlineReserve", company, ["companyId"]);
  add(settings, "offlineEmergencyReset");

  return specs;
}

async function makePlan(tx: Tx, companyId: string) {
  const workshop = await tx.company.findUnique({ where: { id: companyId }, select: {
    name: true, platformBlockedAt: true, hourPrice: true, utcOffset: true, dayStart: true, dayEnd: true,
    documentNumberWidth: true, customDicts: true, alignmentReminderWorkId: true,
  } });
  if (!workshop) throw new UserError("СТО не найдена");
  const [connection, reserve, sync, workstation, mailboxCount] = await Promise.all([
    tx.arhConnection.findUnique({ where: { companyId }, select: { connectionId: true, remoteOrganizationId: true, active: true, revokedAt: true } }),
    tx.offlineReserve.findUnique({ where: { companyId }, select: { phase: true } }),
    tx.offlineDesktopSync.findUnique({ where: { companyId }, select: { companyId: true } }),
    tx.offlineWorkstation.findUnique({ where: { companyId }, select: { pairedAt: true } }),
    tx.diagnosticMailbox.count({ where: { companyId, enabled: true } }),
  ]);
  const revocation = connection && await tx.arhRevocationOutbox.findUnique({
    where: { connectionId: connection.connectionId }, select: { deliveredAt: true },
  });
  const blockers: string[] = [];
  if (workshop.platformBlockedAt) blockers.push("СТО заблокирована. Разблокируйте её перед очисткой.");
  if (connection && (connection.active || !connection.revokedAt || (revocation && !revocation.deliveredAt))) {
    blockers.push("Штатно отключите интеграцию АвтоРемХаб и дождитесь подтверждения отключения.");
  }
  if ((reserve && reserve.phase !== "ONLINE") || sync || workstation?.pairedAt) {
    blockers.push("Штатно отключите автоматический резерв и отвяжите ПК. Иначе данные могут восстановиться из локальной базы.");
  }
  if (mailboxCount) blockers.push("Отключите получение диагностических отчётов из почты перед очисткой.");

  const specs = resetSpecs(companyId, connection?.connectionId);
  const hash = createHash("sha256").update(JSON.stringify([companyId, workshop, connection, blockers]));
  const rows = new Map<string, number>();
  const entries = [];
  for (const spec of specs) {
    const model = tx[spec.model] as unknown as Delegate;
    const ids = await model.findMany({
      where: spec.where,
      select: Object.fromEntries(spec.keys.map(key => [key, true as const])),
      orderBy: spec.keys.map(key => ({ [key]: "asc" as const })),
    });
    hash.update(JSON.stringify([spec.model, ids]));
    rows.set(spec.group, (rows.get(spec.group) ?? 0) + ids.length);
    entries.push({ spec, model, count: ids.length });
  }
  const summary = {
    workshopName: workshop.name, digest: hash.digest("hex"), blockers,
    rows: Array.from(rows, ([label, count]) => ({ label, count })),
    total: entries.reduce((sum, e) => sum + e.count, 0),
  };
  return { entries, connection, summary };
}

export function previewWorkshopReset(companyId: string) {
  return prisma.$transaction(async tx => (await makePlan(tx, companyId)).summary, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000,
  });
}

export async function resetWorkshopData(companyId: string, digest: string) {
  try {
    return await prisma.$transaction(async tx => {
      await lockReserve(tx, companyId);
      await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${companyId} FOR UPDATE`;
      const { entries, connection, summary } = await makePlan(tx, companyId);
      if (summary.digest !== digest) throw new UserError("Состав данных изменился. Повторите предварительный просмотр.");
      if (summary.blockers.length) throw new UserError(summary.blockers[0]);
      await tx.$queryRaw`SELECT offline_assert_cloud_writable(${companyId})::text`;
      // Keep security tombstones, not operational data. Old connection IDs must never be reused.
      if (connection) await tx.arhPairingCancellation.upsert({
        where: { connectionId: connection.connectionId },
        create: { connectionId: connection.connectionId, remoteOrganizationId: connection.remoteOrganizationId },
        update: {},
      });
      for (const { spec, model, count } of entries) {
        if (!count) continue;
        const result = await model.deleteMany({ where: spec.where });
        if (result.count !== count) throw new UserError("Состав данных изменился. Повторите предварительный просмотр.");
      }
      await tx.company.update({ where: { id: companyId }, data: {
        hourPrice: 0, utcOffset: 180, dayStart: 540, dayEnd: 1260,
        documentNumberWidth: 5, customDicts: [], alignmentReminderWorkId: null,
      } });
      // Verify no operational rows remain before committing the atomic reset.
      if ((await makePlan(tx, companyId)).summary.total !== 0) {
        throw new UserError("После очистки остались данные. Остановите загрузки и повторите предварительный просмотр.");
      }
      return summary.total;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 60_000 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new UserError("Данные сейчас обновляются. Повторите предварительный просмотр.");
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.message.includes("STO_OFFLINE_READ_ONLY")) {
      throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
    }
    throw error;
  }
}
