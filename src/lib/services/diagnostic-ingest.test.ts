import { beforeEach, describe, expect, it, vi } from "vitest";
import { ingestLaunchPdf } from "./diagnostic-ingest";

const { tx, extract } = vi.hoisted(() => ({
  tx: {
    company: { findUniqueOrThrow: vi.fn() },
    vehicle: { findMany: vi.fn() },
    vehicleDocument: { findUnique: vi.fn(), upsert: vi.fn() },
    workOrder: { findMany: vi.fn() },
  },
  extract: vi.fn(),
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    prisma: {
      arhPairingCancellation: actual.prisma.arhPairingCancellation,
      arhRevocationOutbox: actual.prisma.arhRevocationOutbox,
      arhConnection: actual.prisma.arhConnection,
      company: actual.prisma.company,
      user: actual.prisma.user,
      $executeRaw: actual.prisma.$executeRaw.bind(actual.prisma),
      $transaction: (operation: unknown) => {
        if (typeof operation === "function") return operation(tx);
        return actual.prisma.$transaction(operation as Parameters<typeof actual.prisma.$transaction>[0] & []);
      },
    },
  };
});
vi.mock("./pdf-text", () => ({ extractPdfText: extract }));

const pdf = Buffer.from("%PDF-synthetic");
const receivedAt = new Date("2025-04-15T12:00:00Z");

describe("diagnostic ingestion", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    extract.mockResolvedValue("VIN:TEST1234567890123\nВремя испытания:2025-04-15 10:00:00");
    tx.company.findUniqueOrThrow.mockResolvedValue({ utcOffset: 180 });
    tx.vehicle.findMany.mockResolvedValue([{ id: "vehicle-a" }]);
    tx.vehicleDocument.findUnique.mockResolvedValue(null);
    tx.vehicleDocument.upsert.mockResolvedValue({ id: "document-a" });
    tx.workOrder.findMany.mockResolvedValue([{ id: "order-a" }]);
  });

  it("scopes vehicle and order lookup to the organization", async () => {
    expect(await ingestLaunchPdf("company-a", pdf, receivedAt))
      .toEqual({ status: "STORED", id: "document-a" });
    expect(tx.vehicle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: "company-a", vin: { equals: "TEST1234567890123", mode: "insensitive" } },
    }));
    expect(tx.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: "company-a", vehicleId: "vehicle-a" }),
    }));
    expect(tx.vehicleDocument.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        companyId: "company-a", vehicleId: "vehicle-a", workOrderId: "order-a",
        performedAt: new Date("2025-04-15T07:00:00Z"),
      }),
    }));
  });

  it("does not attach a report when the VIN is ambiguous", async () => {
    tx.vehicle.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    expect(await ingestLaunchPdf("company-a", pdf, receivedAt))
      .toEqual({ status: "UNMATCHED_VIN" });
    expect(tx.vehicleDocument.upsert).not.toHaveBeenCalled();
  });

  it("returns the existing document without creating a duplicate", async () => {
    tx.vehicleDocument.findUnique.mockResolvedValue({ id: "existing" });
    expect(await ingestLaunchPdf("company-a", pdf, receivedAt))
      .toEqual({ status: "DUPLICATE", id: "existing" });
    expect(tx.vehicleDocument.upsert).not.toHaveBeenCalled();
  });

  it("keeps the vehicle document unlinked when multiple orders qualify", async () => {
    tx.workOrder.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    await ingestLaunchPdf("company-a", pdf, receivedAt);
    expect(tx.vehicleDocument.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ workOrderId: null }),
    }));
  });

  it("does not associate a report without a reliable date", async () => {
    extract.mockResolvedValue("VIN:TEST1234567890123");
    await ingestLaunchPdf("company-a", pdf, receivedAt);
    expect(tx.workOrder.findMany).not.toHaveBeenCalled();
    expect(tx.vehicleDocument.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ workOrderId: null, performedAt: null }),
    }));
  });
});
