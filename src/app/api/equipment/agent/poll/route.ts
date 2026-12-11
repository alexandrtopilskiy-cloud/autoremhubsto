import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { authenticateEquipmentAgent } from "@/lib/services/equipment-agent-auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const agent = await authenticateEquipmentAgent(request);
  if (!agent) return Response.json({ error: "unauthorized" }, { status: 401 });
  const now = new Date();
  const scope = { equipmentOrder: { companyId: agent.companyId, deviceId: agent.id, device: { enabled: true } } };
  const command = await prisma.$transaction(async tx => {
    // An expired mutation may already have reached the stand. Never replay blindly.
    await tx.equipmentCommand.updateMany({
      where: { ...scope, status: "LEASED", leaseUntil: { lt: now }, kind: { in: ["ADD", "UPDATE", "REMOVE"] } },
      data: { status: "NEEDS_REVIEW", errorCode: "LEASE_EXPIRED" },
    });
    await tx.equipmentCommand.updateMany({
      where: { ...scope, status: "LEASED", leaseUntil: { lt: now }, kind: { in: ["TEST", "REPORT"] } },
      data: { status: "PENDING", leaseToken: null, leaseUntil: null },
    });
    // Schedule at most one report check per poll, with a per-order cooldown.
    const reportDue = await tx.equipmentOrder.findFirst({
      where: { companyId: agent.companyId, deviceId: agent.id, device: { enabled: true },
        status: "SENT", result: { is: null }, commands: { none: { OR: [
          { status: { in: ["PENDING", "LEASED", "NEEDS_REVIEW"] } },
          { kind: "REPORT", updatedAt: { gt: new Date(now.getTime() - 15000) } },
        ] } } },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    if (reportDue) await tx.equipmentCommand.create({ data: { equipmentOrderId: reportDue.id, kind: "REPORT" } });
    const candidate = await tx.equipmentCommand.findFirst({
      where: { ...scope, status: "PENDING", equipmentOrder: { ...scope.equipmentOrder, commands: { none: { status: { in: ["LEASED", "NEEDS_REVIEW"] } } } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { equipmentOrder: { select: { externalId: true } } },
    });
    if (!candidate) return null;
    const leaseToken = randomUUID();
    const changed = await tx.equipmentCommand.updateMany({
      where: { id: candidate.id, status: "PENDING", ...scope },
      data: { status: "LEASED", leaseToken, leaseUntil: new Date(now.getTime() + 120000), attempts: { increment: 1 } },
    });
    if (changed.count !== 1) return null;
    return { id: candidate.id, kind: candidate.kind, externalId: candidate.equipmentOrder.externalId, payload: candidate.payload, leaseToken };
  }, { isolationLevel: "Serializable" }).catch(error => {
    if (error?.code === "P2034") return null;
    throw error;
  });
  if (command) console.info(JSON.stringify({ component: "equipment", event: "command_leased", deviceId: agent.id, commandId: command.id, kind: command.kind }));
  return Response.json({ command }, { headers: { "Cache-Control": "no-store" } });
}
