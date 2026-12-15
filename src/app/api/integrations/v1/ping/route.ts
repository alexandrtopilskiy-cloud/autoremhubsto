import { limitArhRequest } from "@/lib/services/arh-rate-limit";
import { authenticateArhToken } from "@/lib/services/arh-connection";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const limited = limitArhRequest("ping");
  if (limited) return limited;
  const token = (request.headers.get("authorization") ?? "").match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  const context = token ? await authenticateArhToken(token) : null;
  if (!context) return Response.json({ error: "unauthorized" }, { status: 401 });
  return Response.json({ connectionId: context.connectionId, active: true, version: 1 },
    { headers: { "Cache-Control": "no-store" } });
}
