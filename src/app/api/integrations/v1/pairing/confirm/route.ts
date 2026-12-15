import { limitArhRequest } from "@/lib/services/arh-rate-limit";
import { confirmArhConnection } from "@/lib/services/arh-connection";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const limited = limitArhRequest("confirm");
  if (limited) return limited;
  const token = (request.headers.get("authorization") ?? "").match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (typeof body?.connectionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.connectionId)) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  if (!await confirmArhConnection(body.connectionId, token)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  return Response.json({ active: true });
}
