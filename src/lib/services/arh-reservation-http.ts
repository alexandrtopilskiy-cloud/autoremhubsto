import { applyArhProduction, checkArhProductionReadiness, ProductionError } from "./arh-production";
import { productionInput } from "./arh-production-contract";
import { UserError } from "../errors";
import { isLocalRuntime } from "../local-runtime";
import { authenticateArhToken } from "./arh-connection";
import { limitArhRequest } from "./arh-rate-limit";
import {
  confirmArhHold, createArhHold, getArhReservation, holdInput,
  rebookArhHold, releaseArhHold, ReservationError, reservationTransitionInput,
} from "./arh-reservation";

const MAX_BODY_BYTES = 64 * 1024;
const transitionBody = reservationTransitionInput.omit({ reservationId: true }).strict();
type Mutation = "hold" | "confirm" | "release" | "rebook";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function tokenFrom(request: Request) {
  return (request.headers.get("authorization") ?? "").match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
}

async function readJson(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw new ReservationError("invalid_request");
    if (Number(length) > MAX_BODY_BYTES) throw new ReservationError("payload_too_large");
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !request.body) {
    throw new ReservationError("invalid_request");
  }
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
        throw new ReservationError("payload_too_large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof ReservationError) throw error;
    throw new ReservationError("invalid_request");
  } finally { reader.releaseLock(); }
}

function failure(error: unknown) {
  if (error instanceof ReservationError) {
    const { code, operationId } = error;
    let status: number;
    switch (code) {
      case "unauthorized": status = 401; break;
      case "invalid_request": status = 400; break;
      case "reservation_not_found": status = 404; break;
      case "payload_too_large": status = 413; break;
      case "invalid_route": status = 422; break;
      case "station_unavailable":
      case "missing_mapping":
      case "no_capable_post":
      case "slot_conflict":
      case "idempotency_conflict":
      case "reservation_state_conflict":
      case "reservation_exists":
      case "stale_revision":
      case "operation_snapshot_unavailable":
      case "operation_set_changed":
      case "details_conflict":
      case "route_unchanged": status = 409; break;
      default: return json({ error: "reservation_unavailable" }, 503);
    }
    return json({ error: code, ...(operationId ? { operationId } : {}) }, status);
  }
  return json({ error: "reservation_unavailable" }, 503);
}

export async function reservationMutation(request: Request, action: Mutation, reservationId?: string) {
  if (isLocalRuntime()) return json({ error: "not_available" }, 404);
  const limited = limitArhRequest("reservationWrite");
  if (limited) return limited;
  try {
    const token = tokenFrom(request);
    const context = token ? await authenticateArhToken(token) : null;
    if (!token || !context) return json({ error: "unauthorized" }, 401);
    // One technical switch for the whole environment; no pilot-tenant list.
    if (process.env.STO_ARH_RESERVATION_WRITES !== "1") return json({ error: "reservations_disabled" }, 503);
    if (action !== "hold" && !/^[A-Za-z0-9_-]{1,128}$/.test(reservationId ?? "")) {
      return json({ error: "invalid_request" }, 400);
    }
    if (new URL(request.url).search) return json({ error: "invalid_request" }, 400);
    const body = await readJson(request);
    if (action === "hold" || action === "rebook") {
      const input = holdInput.safeParse(body);
      if (!input.success) return json({ error: "invalid_request" }, 400);
      return json(action === "hold"
        ? await createArhHold(token, input.data)
        : await rebookArhHold(token, { ...input.data, reservationId }));
    }
    const input = transitionBody.safeParse(body);
    if (!input.success) return json({ error: "invalid_request" }, 400);
    const command = { ...input.data, reservationId };
    return json(action === "confirm"
      ? await confirmArhHold(token, command)
      : await releaseArhHold(token, command));
  } catch (error) {
    return failure(error);
  }
}

export async function reservationStatus(request: Request, selector: unknown) {
  if (isLocalRuntime()) return json({ error: "not_available" }, 404);
  const limited = limitArhRequest("reservationRead");
  if (limited) return limited;
  try {
    const token = tokenFrom(request);
    if (!token) return json({ error: "unauthorized" }, 401);
    return json(await getArhReservation(token, selector));
  } catch (error) {
    return failure(error);
  }
}

export async function productionMutation(request: Request, reservationId: string, readiness = false) {
  if (isLocalRuntime()) return json({error:"not_available"},404);
  const limited = limitArhRequest(readiness ? "reservationRead" : "reservationWrite");
  if (limited) return limited;
  try {
    const token = tokenFrom(request);
    if (!token || !await authenticateArhToken(token)) return json({error:"unauthorized"},401);
    if (process.env.STO_ARH_PRODUCTION_WRITES !== "1") return json({error:"production_disabled"},503);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(reservationId) || new URL(request.url).search) return json({error:"invalid_request"},400);
    const parsed = productionInput.safeParse(await readJson(request));
    if (!parsed.success) return json({error:"invalid_request"},400);
    return json(readiness ? await checkArhProductionReadiness(token,reservationId,parsed.data) : await applyArhProduction(token,reservationId,parsed.data));
  } catch (e) {
    if (e instanceof ProductionError) return json({error:e.code}, e.code === "unauthorized" ? 401 : e.code === "production_disabled" ? 503 : 409);
    if (e instanceof UserError) return json({error:"order_validation_failed"},409);
    return failure(e);
  }
}
