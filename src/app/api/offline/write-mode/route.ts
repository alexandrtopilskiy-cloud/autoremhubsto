import { hasOnlineConflict, masterReview } from "@/lib/services/sync-review";
import { currentSession } from "@/lib/auth";

export async function GET() {
  const session = await currentSession();
  const review = session?.cloudReadOnly && session.isOfflineMaster && session.role === "OWNER"
    ? await masterReview(session) : null;
  const conflict = session?.cloudReadOnly ? await hasOnlineConflict(session.companyId) : false;
  return Response.json({ readOnly: session?.cloudReadOnly ?? true, conflict, review }, {
    status: session ? 200 : 401,
    headers: { "Cache-Control": "private, no-store" },
  });
}
