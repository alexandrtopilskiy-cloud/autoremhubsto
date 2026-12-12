import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { readFileSync } from "node:fs";
import { createOrder } from "@/lib/services/orders";
import { addVehicle, createClient } from "@/lib/services/clients";
import { enqueueDiagnosticPdf } from "@/lib/services/diagnostic-inbox";
import { readReplica } from "@/lib/services/offline-replica";

async function fixture() {
  const a = await registerCompany({
    companyName: "Test A", name: "Owner A", email: "docs-a@example.com", password: "password1",
  });
  const b = await registerCompany({
    companyName: "Test B", name: "Owner B", email: "docs-b@example.com", password: "password2",
  });
  const client = await createClient(a.company.id, { name: "Test client" });
  const vehicle = await addVehicle(a.company.id, client.id, { make: "Test", model: "Car" });
  return { a: a.company.id, b: b.company.id, vehicleId: vehicle.id, clientId: client.id };
}

describe("vehicle document database constraints", () => {
  it("rejects cross-organization documents and duplicate vehicle hashes", async () => {
    const { a, b, vehicleId } = await fixture();
    const data = {
      companyId: a, vehicleId, source: "LAUNCH",
      pdf: Buffer.from("%PDF-synthetic"), sha256: "a".repeat(64),
    };
    try {
      await expect(prisma.vehicleDocument.create({ data: { ...data, companyId: b } }))
        .rejects.toMatchObject({ code: "P2003" });
      const document = await prisma.vehicleDocument.create({ data });
      await expect(prisma.vehicleDocument.create({ data }))
        .rejects.toMatchObject({ code: "P2002" });
      expect(await prisma.vehicleDocument.findUnique({ where: { id: document.id } }))
        .toMatchObject({ companyId: a, vehicleId, parseStatus: "PENDING" });
    } finally {
      await prisma.vehicleDocument.deleteMany({ where: { companyId: { in: [a, b] } } });
    }
  });

  it("deduplicates incoming PDFs within but not across organizations", async () => {
    const { a, b } = await fixture();
    const pdf = Buffer.from("%PDF-synthetic");
    try {
      const first = await enqueueDiagnosticPdf(a, "LAUNCH", pdf);
      const repeated = await enqueueDiagnosticPdf(a, "LAUNCH", pdf);
      const other = await enqueueDiagnosticPdf(b, "LAUNCH", pdf);
      expect(repeated.id).toBe(first.id);
      expect(other.id).not.toBe(first.id);
      expect(await prisma.diagnosticInbox.count({ where: { companyId: a } })).toBe(1);
      await expect(enqueueDiagnosticPdf(a, "LAUNCH", Buffer.from("invalid")))
        .rejects.toThrow("INVALID_PDF");
    } finally {
      await prisma.diagnosticInbox.deleteMany({ where: { companyId: { in: [a, b] } } });
    }
  });
});

it("keeps cloud diagnostic documents outside the existing offline replica contract", async () => {
  const { a, vehicleId } = await fixture();
  const work = await prisma.work.create({ data: { companyId: a, name: "Replica test service" } });
  const before = await prisma.$transaction((tx) => readReplica(tx, a));
  expect(JSON.parse(before.tables.find(({ table }) => table === "Company")!.rows[0])).not.toHaveProperty("alignmentReminderWorkId");
  try {
    await prisma.vehicleDocument.create({
      data: {
        companyId: a, vehicleId, source: "LAUNCH",
        pdf: Buffer.from("%PDF-synthetic"), sha256: "b".repeat(64),
      },
    });
    await enqueueDiagnosticPdf(a, "LAUNCH", Buffer.from("%PDF-synthetic"));
    await prisma.company.update({ where: { id: a }, data: { alignmentReminderWorkId: work.id } });
    const after = await prisma.$transaction((tx) => readReplica(tx, a));
    expect(after).toEqual(before);
    expect(after.format).toBe(1);
    expect(after.tables.map(({ table }) => table)).not.toContain("VehicleDocument");
    expect(after.tables.map(({ table }) => table)).not.toContain("DiagnosticInbox");
    expect(after.tables.map(({ table }) => table)).not.toContain("DiagnosticMailbox");
    expect(after.tables.map(({ table }) => table)).not.toContain("DiagnosticMailSource");
    expect(after.tables.map(({ table }) => table)).not.toContain("DiagnosticMailIssue");
  } finally {
    await prisma.diagnosticInbox.deleteMany({ where: { companyId: a } });
    await prisma.vehicleDocument.deleteMany({ where: { companyId: a } });
  }
});

it("backfills historical equipment reports without duplicating or removing originals", async () => {
  const { a, vehicleId, clientId } = await fixture();
  const order = await createOrder(a, { clientId, vehicleId });
  const device = await prisma.equipmentDevice.create({ data: { companyId: a, name: "Test stand" } });
  const equipmentOrder = await prisma.equipmentOrder.create({
    data: { companyId: a, workOrderId: order.id, deviceId: device.id, payload: {} },
  });
  const pdf = Buffer.from("%PDF-historical");
  const result = await prisma.equipmentResult.create({
    data: { equipmentOrderId: equipmentOrder.id, pdf, sha256: "c".repeat(64) },
  });
  try {
    const migration = readFileSync(
      "prisma/migrations/20261211160000_vehicle_documents/migration.sql", "utf8",
    );
    const backfill = migration.slice(migration.indexOf('INSERT INTO "VehicleDocument"'));
    expect(backfill).toContain("ON CONFLICT DO NOTHING");
    await prisma.$executeRawUnsafe(backfill);
    await prisma.$executeRawUnsafe(backfill);
    const documents = await prisma.vehicleDocument.findMany({ where: { companyId: a } });
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      companyId: a, vehicleId, workOrderId: order.id, equipmentResultId: result.id,
      source: "TECHNOVECTOR", receivedAt: result.createdAt, performedAt: null,
      sha256: result.sha256, parseStatus: "PENDING",
    });
    expect(Buffer.from(documents[0].pdf)).toEqual(pdf);
    expect(await prisma.equipmentResult.findUnique({ where: { id: result.id } })).not.toBeNull();
  } finally {
    await prisma.vehicleDocument.deleteMany({ where: { companyId: a } });
    await prisma.equipmentResult.delete({ where: { id: result.id } });
    await prisma.equipmentOrder.delete({ where: { id: equipmentOrder.id } });
    await prisma.equipmentDevice.delete({ where: { id: device.id } });
  }
});

it("includes only explicitly confirmed alignment reports and excludes revoked reports", async () => {
  const { setAlignmentConfirmation } = await import("@/lib/services/alignment-confirmation");
  const { a, b, vehicleId, clientId } = await fixture();
  const order = await createOrder(a, { clientId, vehicleId });
  const document = await prisma.vehicleDocument.create({
    data: {
      companyId: a, vehicleId, source: "TECHNOVECTOR",
      pdf: Buffer.from("%PDF-synthetic"), sha256: "d".repeat(64),
      performedAt: new Date("2025-04-15T14:01:00Z"), parseStatus: "PARTIAL",
      rawData: { measurements: [{ initial: -62, final: -61 }], adjustmentConfirmed: false },
    },
  });
  const confirmedCount = () => prisma.vehicleDocument.count({
    where: { companyId: a, vehicleId, source: "TECHNOVECTOR",
      rawData: { path: ["adjustmentConfirmed"], equals: true } },
  });
  try {
    expect(await confirmedCount()).toBe(0);
    await expect(setAlignmentConfirmation(b, order.id, document.id, "test-user", false)).rejects.toThrow();
    expect(await confirmedCount()).toBe(0);
    await setAlignmentConfirmation(a, order.id, document.id, "test-user", false);
    expect(await confirmedCount()).toBe(1);
    expect(await prisma.vehicleDocument.findUnique({ where: { id: document.id } })).toMatchObject({
      rawData: { adjustmentConfirmed: true, adjustmentConfirmedBy: "test-user",
        measurements: [{ initial: -62, final: -61 }] },
    });
    await setAlignmentConfirmation(a, order.id, document.id, "test-user", true);
    expect(await confirmedCount()).toBe(0);
    expect(await prisma.vehicleDocument.findUnique({ where: { id: document.id } })).toMatchObject({
      rawData: { adjustmentConfirmed: false, adjustmentRevokedBy: "test-user",
        measurements: [{ initial: -62, final: -61 }] },
    });
  } finally {
    await prisma.vehicleDocument.deleteMany({ where: { companyId: a } });
  }
});

it("adds only the configured overdue alignment work at its current catalog price", async () => {
  const { addConfiguredAlignmentWork } = await import("@/lib/services/alignment-reminder-work");
  const { a, b, vehicleId, clientId } = await fixture();
  const order = await createOrder(a, { clientId, vehicleId });
  const work = await prisma.work.create({ data: { companyId: a, name: "Test service", price: 250000 } });
  const foreign = await prisma.work.create({ data: { companyId: b, name: "Foreign service", price: 100 } });
  const document = await prisma.vehicleDocument.create({
    data: {
      companyId: a, vehicleId, source: "TECHNOVECTOR", pdf: Buffer.from("%PDF-synthetic"),
      sha256: "e".repeat(64), performedAt: new Date("2025-04-15T14:01:00Z"),
      parseStatus: "PARTIAL", rawData: { adjustmentConfirmed: true },
    },
  });
  const now = new Date("2025-10-16T14:01:00Z");
  const add = (id: string, date = now) => addConfiguredAlignmentWork(a, order.id, id, false, date);
  try {
    await expect(add(work.id)).rejects.toThrow();
    await prisma.company.update({ where: { id: a }, data: { alignmentReminderWorkId: foreign.id } });
    await expect(add(foreign.id)).rejects.toThrow();
    await prisma.company.update({ where: { id: a }, data: { alignmentReminderWorkId: work.id } });
    await expect(add(foreign.id)).rejects.toThrow();
    await expect(add(work.id, new Date("2025-10-15T14:01:00Z"))).rejects.toThrow();
    await prisma.vehicleDocument.update({ where: { id: document.id }, data: { rawData: { adjustmentConfirmed: false } } });
    await expect(add(work.id)).rejects.toThrow();
    await prisma.vehicleDocument.update({ where: { id: document.id }, data: { rawData: { adjustmentConfirmed: true } } });
    await prisma.work.update({ where: { id: work.id }, data: { price: 280000 } });
    await add(work.id);
    await expect(add(work.id)).rejects.toThrow();
    const lines = await prisma.workOrderWork.findMany({ where: { orderId: order.id } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ workId: work.id, name: "Test service", price: 280000, discount: 0 });
  } finally {
    await prisma.vehicleDocument.deleteMany({ where: { companyId: a } });
  }
});

it("preserves cloud PDF history when applying offline vehicle edits", async () => {
  const { applyReplica } = await import("@/lib/services/desktop-merge");
  const { replicaDigest } = await import("@/lib/services/offline-replica");
  const { a, vehicleId } = await fixture();
  const before = await prisma.$transaction(tx => readReplica(tx, a));
  const document = await prisma.vehicleDocument.create({
    data: {
      companyId: a, vehicleId, source: "TECHNOVECTOR",
      pdf: Buffer.from("%PDF-synthetic"), sha256: "f".repeat(64),
      rawData: { adjustmentConfirmed: true },
    },
  });
  try {
    const target = structuredClone(before);
    const vehicles = target.tables.find(table => table.table === "Vehicle")!;
    vehicles.rows = vehicles.rows.map(row => row.replace('"model": "Car"', '"model": "Updated car"'));
    expect(vehicles.rows.some(row => JSON.parse(row).model === "Updated car")).toBe(true);
    target.digest = replicaDigest(a, target.tables);
    const result = await prisma.$transaction(tx => applyReplica(tx, before, target, false));
    expect(result.digest).toBe(target.digest);
    expect(await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).toMatchObject({ model: "Updated car" });
    expect(await prisma.vehicleDocument.findUniqueOrThrow({ where: { id: document.id } })).toEqual(document);
  } finally {
    await prisma.vehicleDocument.deleteMany({ where: { companyId: a } });
  }
});

it("rejects offline deletion of a vehicle with cloud reports without losing data", async () => {
  const { applyReplica } = await import("@/lib/services/desktop-merge");
  const { replicaDigest } = await import("@/lib/services/offline-replica");
  const { a, vehicleId } = await fixture();
  const before = await prisma.$transaction(tx => readReplica(tx, a));
  const document = await prisma.vehicleDocument.create({
    data: {
      companyId: a, vehicleId, source: "TECHNOVECTOR",
      pdf: Buffer.from("%PDF-synthetic"), sha256: "1".repeat(64),
    },
  });
  try {
    const target = structuredClone(before);
    const vehicles = target.tables.find(table => table.table === "Vehicle")!;
    vehicles.rows = vehicles.rows.filter(row => JSON.parse(row).id !== vehicleId);
    target.digest = replicaDigest(a, target.tables);
    await expect(prisma.$transaction(tx => applyReplica(tx, before, target, false)))
      .rejects.toThrow("Нельзя удалить автомобиль с диагностическими отчётами");
    expect(await prisma.$transaction(tx => readReplica(tx, a))).toEqual(before);
    expect(await prisma.vehicleDocument.findUniqueOrThrow({ where: { id: document.id } })).toEqual(document);
  } finally {
    await prisma.vehicleDocument.deleteMany({ where: { companyId: a } });
  }
});
