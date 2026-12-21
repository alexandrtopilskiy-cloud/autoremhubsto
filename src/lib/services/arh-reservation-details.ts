import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { ReservationError } from "./arh-reservation-receipt";
export const ARH_CLIENT = "АвтоРемХаб";
export const ARH_HELD = "Зарезервированно АвтоРемХаб";
const text = (max: number) => z.string().trim().min(1).max(max);
const decimal = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/);
export const reservationDetailsInput = z.object({
  requestNumber: text(128), amount: z.number().int().min(0).max(2147483647),
  vehicle: z.object({ id: z.string().uuid(), make: text(128), model: text(128),
    vin: z.string().max(64), plate: z.string().max(64), year: z.number().int().min(1800).max(2200).nullable() }).strict(),
  works: z.array(z.object({ operationId: z.string().uuid(), name: text(512), normHours: decimal, quantity: decimal }).strict()).min(1).max(50),
}).strict();
const storedDetails = reservationDetailsInput.extend({ clientId: text(128), vehicleId: text(128) }).strict();
export type ReservationDetails = z.infer<typeof storedDetails>;
export function parseReservationDetails(raw: unknown): ReservationDetails | null {
  const result = storedDetails.safeParse(raw);
  return result.success ? result.data : null;
}
// Runs inside the authenticated schedule transaction. Never transfer an
// existing vehicle to another client, nor guess among duplicate records.
export async function resolveReservationDetails(tx: Prisma.TransactionClient, companyId: string,
  input: z.infer<typeof reservationDetailsInput>, operationIds: string[]): Promise<ReservationDetails> {
  const ids = input.works.map(w => w.operationId);
  if (new Set(ids).size !== ids.length || ids.length !== operationIds.length ||
      operationIds.some(id => !ids.includes(id))) throw new ReservationError("invalid_request");
  const matches = await tx.client.findMany({
    where: { companyId, name: { equals: ARH_CLIENT, mode: "insensitive" } }, take: 2,
  });
  if (matches.length > 1 || matches[0]?.archived) throw new ReservationError("details_conflict");
  const client = matches[0] ?? await tx.client.create({ data: { companyId, kind: "LEGAL", name: ARH_CLIENT } });
  const { vin, plate, make, model, year } = input.vehicle;
  const normalizedVin = vin.trim().toUpperCase(), normalizedPlate = plate.trim().toUpperCase();
  if (!normalizedVin && !normalizedPlate) throw new ReservationError("details_conflict");
  const vehicles = await tx.vehicle.findMany({
    where: { companyId, ...(normalizedVin ? { vin: { equals: normalizedVin, mode: "insensitive" } }
      : { plate: { equals: normalizedPlate, mode: "insensitive" } }) }, take: 2,
  });
  if (vehicles.length > 1) throw new ReservationError("details_conflict");
  const vehicle = vehicles[0] ?? await tx.vehicle.create({
    data: { companyId, clientId: client.id, make, model, year, vin: normalizedVin || null, plate: normalizedPlate || null },
  });
  return { ...input, clientId: client.id, vehicleId: vehicle.id };
}
