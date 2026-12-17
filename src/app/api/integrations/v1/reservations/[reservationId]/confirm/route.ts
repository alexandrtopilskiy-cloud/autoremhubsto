import { reservationMutation } from "@/lib/services/arh-reservation-http";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ reservationId: string }> }) {
  const { reservationId } = await context.params;
  return reservationMutation(request, "confirm", reservationId);
}
