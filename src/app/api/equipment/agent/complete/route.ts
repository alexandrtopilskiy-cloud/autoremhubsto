import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { authenticateEquipmentAgent } from "@/lib/services/equipment-agent-auth";
import { z } from "zod";

export const runtime = "nodejs";
const maxBody = 33 * 1024 * 1024;
const schema = z.object({
  id: z.string().min(1).max(128),
  leaseToken: z.string().uuid(),
  outcome: z.enum(["SUCCESS", "FAILED", "UNCERTAIN", "NOT_READY"]),
  errorCode: z.enum(["UNAUTHORIZED", "REJECTED", "TRANSPORT", "INVALID_RESPONSE", "LOCAL_CONFIG"]).optional(),
  pdfBase64: z.string().max(32 * 1024 * 1024).optional(),
}).strict();

export async function POST(request: Request) {
  const agent = await authenticateEquipmentAgent(request);
  if (!agent) return Response.json({ error: "unauthorized" }, { status: 401 });
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "missing body" }, { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBody) {
        await reader.cancel();
        return Response.json({ error: "body too large" }, { status: 413 });
      }
      chunks.push(value);
    }
  } catch {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }
  let raw: unknown;
  try { raw = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return Response.json({ error: "invalid JSON" }, { status: 400 }); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return Response.json({ error: "invalid payload" }, { status: 400 });
  const input = parsed.data;
  let pdf: Buffer | undefined;
  if (input.pdfBase64 !== undefined) {
    pdf = Buffer.from(input.pdfBase64, "base64");
    if (input.outcome !== "SUCCESS" || pdf.toString("base64") !== input.pdfBase64 ||
        pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
      return Response.json({ error: "invalid PDF" }, { status: 400 });
    }
  }
  const result = await prisma.$transaction(async tx => {
    const command = await tx.equipmentCommand.findFirst({
      where: { id: input.id, leaseToken: input.leaseToken,
        equipmentOrder: { companyId: agent.companyId, deviceId: agent.id, device: { enabled: true } } },
      include: { equipmentOrder: { select: { id: true, status: true } } },
    });
    if (!command) return 404;
    if ((command.kind === "REPORT" && input.outcome === "SUCCESS") !== Boolean(pdf)) return 400;
    if (input.outcome === "NOT_READY" && command.kind !== "REPORT") return 400;
    if (command.status === "SUCCEEDED" && input.outcome === "SUCCESS") {
      if (pdf) {
        const saved = await tx.equipmentResult.findUnique({ where: { equipmentOrderId: command.equipmentOrderId }, select: { sha256: true } });
        if (saved?.sha256 !== createHash("sha256").update(pdf).digest("hex")) return 409;
      }
      return 200;
    }
    // A lost HTTP acknowledgement must not trap the agent's durable journal.
    const completionError = input.outcome === "NOT_READY" ? "REPORT_NOT_READY" : input.errorCode ?? null;
    const expectedFailure = input.outcome === "UNCERTAIN" ||
      (["ADD", "UPDATE", "REMOVE"].includes(command.kind) && input.errorCode === "TRANSPORT") ? "NEEDS_REVIEW" : "FAILED";
    if (input.outcome !== "SUCCESS" && command.status === expectedFailure &&
        command.leaseUntil === null && command.errorCode === completionError) return 200;
    if (command.status !== "LEASED" && !(command.status === "NEEDS_REVIEW" && command.errorCode === "LEASE_EXPIRED")) return 409;
    const mutation = ["ADD", "UPDATE", "REMOVE"].includes(command.kind);
    const status = input.outcome === "SUCCESS" ? "SUCCEEDED" :
      input.outcome === "UNCERTAIN" || (mutation && input.errorCode === "TRANSPORT") ? "NEEDS_REVIEW" : "FAILED";
    const updated = await tx.equipmentCommand.updateMany({
      where: { id: command.id, leaseToken: input.leaseToken, status: command.status },
      data: { status, leaseUntil: null, errorCode: input.outcome === "NOT_READY" ? "REPORT_NOT_READY" : input.errorCode ?? null },
    });
    if (updated.count !== 1) return 409;
    if (status === "NEEDS_REVIEW" && mutation) {
      await tx.equipmentOrder.update({ where: { id: command.equipmentOrderId }, data: { status: "NEEDS_REVIEW" } });
    }
    if (status === "SUCCEEDED") {
      if (pdf) {
        const sha256 = createHash("sha256").update(pdf).digest("hex");
        const saved = await tx.equipmentResult.upsert({
          where: { equipmentOrderId: command.equipmentOrderId },
          create: { equipmentOrderId: command.equipmentOrderId, pdf: new Uint8Array(pdf), sha256 },
          update: { pdf: new Uint8Array(pdf), sha256 },
        });
        const order = await tx.equipmentOrder.findUniqueOrThrow({where:{id:command.equipmentOrderId},select:{workOrderId:true,workOrder:{select:{vehicleId:true}}}});
        // Preserve earlier PDFs when the stand regenerates a report.
        await tx.vehicleDocument.updateMany({
          where: { companyId: agent.companyId, equipmentResultId: saved.id, sha256: { not: sha256 } },
          data: { equipmentResultId: null },
        });
        if (order.workOrder.vehicleId) {
          const identity = { companyId: agent.companyId, vehicleId: order.workOrder.vehicleId, sha256 };
          const document = await tx.vehicleDocument.upsert({
            where: { companyId_vehicleId_sha256: identity },
            create: {
              ...identity, workOrderId: order.workOrderId, source: "TECHNOVECTOR",
              equipmentResultId: saved.id, pdf: new Uint8Array(pdf),
            },
            update: {},
          });
          // A previously archived version may become current again. Do not
          // steal a document linked to another result or change its history.
          if (document.source === "TECHNOVECTOR" && document.workOrderId === order.workOrderId &&
              document.equipmentResultId === null) {
            await tx.vehicleDocument.updateMany({
              where: { id: document.id, companyId: agent.companyId, equipmentResultId: null },
              data: { equipmentResultId: saved.id },
            });
          }
        }
      }
      const next = command.kind === "REPORT" ? "COMPLETED" : command.kind === "REMOVE" ? "WITHDRAWN" :
        command.kind === "ADD" || command.kind === "UPDATE" ? "SENT" : null;
      if (next) await tx.equipmentOrder.update({ where: { id: command.equipmentOrderId }, data: { status: next } });
    }
    return 200;
  }, { isolationLevel: "Serializable" }).catch(error => {
    if (error?.code === "P2034") return 409;
    throw error;
  });
  console.info(JSON.stringify({ component: "equipment", event: "command_completion", deviceId: agent.id, commandId: input.id, outcome: input.outcome, errorCode: input.errorCode, pdfBytes: pdf?.length ?? 0, status: result }));
  return Response.json(result === 200 ? { ok: true } : { error: "command rejected" }, { status: result, headers: { "Cache-Control": "no-store" } });
}
