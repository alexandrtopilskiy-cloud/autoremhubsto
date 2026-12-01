import { notFound } from "next/navigation";
import { requireSession } from "./auth";

export async function requirePlatformAdmin() {
  const session = await requireSession();
  if (!session.isPlatformAdmin) notFound();
  return session;
}
