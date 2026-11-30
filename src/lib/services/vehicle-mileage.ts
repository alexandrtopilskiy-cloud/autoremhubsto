import { Prisma } from "@prisma/client";
import { prisma } from "../db";

/** Last recorded reading by visit date, including zero and ignoring visits without a reading. */
export async function latestVehicleMileages(
  companyId: string, vehicleIds: string[], before?: { orderId: string; acceptedAt: Date },
): Promise<Record<string, { mileage: number; acceptedAt: Date } | undefined>> {
  if (!vehicleIds.length) return {};
  const bound = before ? Prisma.sql`AND "acceptedAt" <= ${before.acceptedAt} AND id <> ${before.orderId}` : Prisma.empty;
  const rows = await prisma.$queryRaw<{ vehicleId: string; mileage: number; acceptedAt: Date }[]>`
    SELECT DISTINCT ON ("vehicleId") "vehicleId", mileage, "acceptedAt"
    FROM "WorkOrder"
    WHERE "companyId" = ${companyId} AND "vehicleId" IN (${Prisma.join(vehicleIds)}) AND mileage IS NOT NULL ${bound}
    ORDER BY "vehicleId", "acceptedAt" DESC, number DESC, id DESC
  `;
  return Object.fromEntries(rows.map(({ vehicleId, mileage, acceptedAt }) => [vehicleId, { mileage, acceptedAt }]));
}
