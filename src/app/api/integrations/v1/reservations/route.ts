import { reservationMutation, reservationStatus } from "@/lib/services/arh-reservation-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return reservationMutation(request, "hold");
}

// Recover the reservation identity when the initial response was lost.
export function GET(request: Request) {
  const params = [...new URL(request.url).searchParams.entries()];
  const selector = params.length === 1 && params[0][0] === "requestId" ? { requestId: params[0][1] } : null;
  return reservationStatus(request, selector);
}
