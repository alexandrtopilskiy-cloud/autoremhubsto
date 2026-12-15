import { limitArhRequest } from "@/lib/services/arh-rate-limit";
import { timingSafeEqual } from "node:crypto";
import { cancelArhPairing } from "@/lib/services/arh-connection";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const limited = limitArhRequest("exchange");
  if (limited) return limited;
  const secret = process.env.ARH_BOOTSTRAP_TOKEN;
  const supplied = request.headers.get("authorization") ?? "";
  const expected = Buffer.from("Bearer " + (secret ?? ""));
  const actual = Buffer.from(supplied);
  if (!secret || secret.length < 43 || actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json();
    if (!body || ["connectionId", "remoteOrganizationId"]
      .some(key => typeof body[key] !== "string")) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const result = await cancelArhPairing(body);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "cancellation_failed" }, { status: 409 });
  }
}
