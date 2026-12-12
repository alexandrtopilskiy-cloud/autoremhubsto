import { prisma } from "@/lib/db";
import { UserError } from "@/lib/errors";

export async function setAlignmentConfirmation(
  companyId: string, orderId: string, id: string, userId: string, revoke: boolean,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const order = await tx.workOrder.findFirst({
      where: { id: orderId, companyId }, select: { vehicleId: true },
    });
    if (!order?.vehicleId) throw new UserError("Автомобиль не выбран");
    const doc = await tx.vehicleDocument.findFirst({
      where: {
        id, companyId, vehicleId: order.vehicleId, source: "TECHNOVECTOR",
        parseStatus: "PARTIAL", performedAt: { lte: new Date() },
      },
      select: { rawData: true },
    });
    const data = doc?.rawData;
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        !Array.isArray(data.measurements) || !data.measurements.length) {
      throw new UserError("Отчёт не готов к подтверждению");
    }
    await tx.vehicleDocument.updateMany({
      where: { id, companyId, vehicleId: order.vehicleId, parseStatus: "PARTIAL" },
      data: { rawData: revoke
        ? { ...data, adjustmentConfirmed: false, adjustmentRevokedAt: new Date().toISOString(), adjustmentRevokedBy: userId }
        : { ...data, adjustmentConfirmed: true, adjustmentConfirmedAt: new Date().toISOString(), adjustmentConfirmedBy: userId } },
    });
  }, { isolationLevel: "Serializable" });
}
