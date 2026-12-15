import { limitArhRequest } from "@/lib/services/arh-rate-limit";
import { receiveArhRevocation } from "@/lib/services/arh-connection";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ connectionId: string }> }) {
  const limited = limitArhRequest("revoke");
  if (limited) return limited;
  const token = (request.headers.get("authorization") ?? "").match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  const { connectionId } = await context.params;
  const result = token ? await receiveArhRevocation(connectionId, token) : null;
  return Response.json(result ?? { error: "unauthorized" }, {
    status: result ? 200 : 401,
    headers: { "Cache-Control": "no-store" },
  });
}
