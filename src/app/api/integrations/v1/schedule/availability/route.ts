import { isLocalRuntime } from "@/lib/local-runtime";
import { limitArhRequest } from "@/lib/services/arh-rate-limit";
import { authenticateArhToken } from "@/lib/services/arh-connection";
import { availabilityPreviewInput, availabilityFailure, AvailabilityError, getArhAvailability } from "@/lib/services/arh-availability";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 64 * 1024;
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function readJson(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length && Number(length) > MAX_BODY_BYTES) throw new AvailabilityError(413, "payload_too_large");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !request.body)
    throw new AvailabilityError(400, "invalid_request");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AvailabilityError(413, "payload_too_large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof AvailabilityError) throw error;
    throw new AvailabilityError(400, "invalid_request");
  } finally { reader.releaseLock(); }
}

// POST permits a bounded multi-work payload without placing it in URLs/logs.
// This endpoint does not mutate scheduling state.
export async function POST(request: Request) {
  if (isLocalRuntime()) return json({ error: "not_available" }, 404);
  const limited = limitArhRequest("availability");
  if (limited) return limited;
  try {
    const token = (request.headers.get("authorization") ?? "").match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    const context = token ? await authenticateArhToken(token) : null;
    if (!token || !context) return json({ error: "unauthorized" }, 401);
    const input = availabilityPreviewInput.safeParse(await readJson(request));
    if (!input.success) return json({ error: "invalid_request" }, 400);
    return json(await getArhAvailability(context, token, input.data));
  } catch (error) {
    const failure = availabilityFailure(error);
    return json(failure.body, failure.status);
  }
}
