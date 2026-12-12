import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { extractPdfText } from "./pdf-text";
import { parseAlignmentText } from "./alignment-text";

export const alignmentPendingFilter = {
  OR: [
    { parseStatus: "PENDING" },
    { parseStatus: "PARTIAL", parserVersion: "technovector-text-1" },
  ],
};

export async function extractAlignmentDocument(companyId: string, id: string) {
  const doc = await prisma.vehicleDocument.findFirst({
    where: { id, companyId, source: "TECHNOVECTOR", ...alignmentPendingFilter },
    select: {
      pdf: true, sha256: true, parseStatus: true, parserVersion: true, rawData: true,
      vehicle: { select: { vin: true } },
      company: { select: { utcOffset: true } },
    },
  });
  if (!doc) return;

  const where = { id, companyId, sha256: doc.sha256, parseStatus: doc.parseStatus, parserVersion: doc.parserVersion };
  try {
    if (createHash("sha256").update(doc.pdf).digest("hex") !== doc.sha256) {
      throw new Error("INTEGRITY");
    }
    const rawText = await extractPdfText(doc.pdf);
    const parsed = parseAlignmentText(rawText);
    const previous = doc.rawData;
    const rawData = {
      ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}),
      ...parsed,
      adjustmentConfirmed: Boolean(previous && typeof previous === "object" && !Array.isArray(previous) && previous.adjustmentConfirmed === true),
    };
    const vinMismatch = Boolean(
      rawData.vin && doc.vehicle.vin && rawData.vin !== doc.vehicle.vin.trim().toUpperCase(),
    );
    const localDate = rawData.endedAtLocal ?? rawData.startedAtLocal;
    const performedAt = localDate
      ? new Date(Date.parse(localDate + "Z") - doc.company.utcOffset * 60_000)
      : null;

    await prisma.vehicleDocument.updateMany({
      where,
      data: {
        rawText, rawData: { ...rawData, adjustmentConfirmed: !vinMismatch && Boolean(performedAt) && rawData.adjustmentConfirmed }, performedAt: vinMismatch ? null : performedAt,
        parseStatus: !vinMismatch && performedAt && rawData.measurements.length
          ? "PARTIAL" : "NEEDS_REVIEW",
        parserVersion: "technovector-text-2",
      },
    });
  } catch {
    await prisma.vehicleDocument.updateMany({ where, data: { parseStatus: "FAILED", parserVersion: "technovector-text-2" } });
  }
}
