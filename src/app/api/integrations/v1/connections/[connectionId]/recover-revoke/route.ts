import { limitArhRequest } from "@/lib/services/arh-rate-limit";
import { recoverArhRevocation } from "@/lib/services/arh-connection";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ connectionId: string }> }) {
  const limited = limitArhRequest("recovery");
  if (limited) return limited;
  const proof = (request.headers.get("authorization") ?? "").match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  const { connectionId } = await context.params;
  const result = proof ? await recoverArhRevocation(connectionId, proof) : null;
  return Response.json(result ?? { error: "unauthorized" }, {
    status: result ? 200 : 401, headers: { "Cache-Control": "no-store" },
  });
}
