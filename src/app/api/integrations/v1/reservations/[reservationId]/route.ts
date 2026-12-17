import { reservationStatus } from "@/lib/services/arh-reservation-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ reservationId: string }> }) {
  const { reservationId } = await context.params;
  return reservationStatus(request, new URL(request.url).search ? null : { reservationId });
}
