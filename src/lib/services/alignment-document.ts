import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { extractPdfText } from "./pdf-text";
import { parseAlignmentText } from "./alignment-text";

export async function extractAlignmentDocument(companyId: string, id: string) {
  const doc = await prisma.vehicleDocument.findFirst({
    where: { id, companyId, source: "TECHNOVECTOR", parseStatus: "PENDING" },
    select: {
      pdf: true, sha256: true,
      vehicle: { select: { vin: true } },
      company: { select: { utcOffset: true } },
    },
  });
  if (!doc) return;

  const where = { id, companyId, sha256: doc.sha256, parseStatus: "PENDING" };
  try {
    if (createHash("sha256").update(doc.pdf).digest("hex") !== doc.sha256) {
      throw new Error("INTEGRITY");
    }
    const rawText = await extractPdfText(doc.pdf);
    const rawData = parseAlignmentText(rawText);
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
        rawText, rawData, performedAt: vinMismatch ? null : performedAt,
        parseStatus: !vinMismatch && performedAt && rawData.measurements.length
          ? "PARTIAL" : "NEEDS_REVIEW",
        parserVersion: "technovector-text-2",
      },
    });
  } catch {
    await prisma.vehicleDocument.updateMany({ where, data: { parseStatus: "FAILED" } });
  }
}
