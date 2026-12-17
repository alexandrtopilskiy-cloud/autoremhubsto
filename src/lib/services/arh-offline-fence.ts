import type { Prisma } from "@prisma/client";
import { UserError } from "../errors";

// Formats 1/2 contain Appointment but not ARH reservation links or commands.
// Even released history must be preserved; no automatic deletion to enable PC mode.
export const ARH_REPLICA_UNSUPPORTED = "Автономный режим недоступен: у СТО есть резервирования ARH. Требуется совместимая версия синхронизации.";

export async function hasArhReservationHistory(tx: Prisma.TransactionClient, companyId: string) {
  return !!(await tx.arhReservation.findFirst({ where: { companyId }, select: { id: true } }));
}

export async function assertArhReplicaCompatible(tx: Prisma.TransactionClient, companyId: string) {
  if (await hasArhReservationHistory(tx, companyId)) throw new UserError(ARH_REPLICA_UNSUPPORTED);
}
