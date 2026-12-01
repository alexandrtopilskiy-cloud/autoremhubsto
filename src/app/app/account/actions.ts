"use server";

import { notFound, redirect } from "next/navigation";
import { fields, run, type FormState } from "@/lib/actions";
import { logout, requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { OFFLINE_READ_ONLY_MESSAGE, UserError } from "@/lib/errors";
import { isLocalRuntime } from "@/lib/local-runtime";
import { changeMemberPassword } from "@/lib/services/staff";

export async function changeOwnPasswordAction(_: FormState, fd: FormData) {
  if (isLocalRuntime()) notFound();
  const session = await requireSession();
  const { companyId, userId } = session;
  const result = await run(async () => {
    if (session.cloudReadOnly) throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
    const membership = await prisma.membership.findUnique({
      where: { userId_companyId: { userId, companyId } }, select: { id: true },
    });
    if (!membership) throw new UserError("Доступ к СТО отозван");
    await changeMemberPassword(companyId, userId, membership.id, fields(fd));
  });
  if (!result?.ok) return result;
  await logout();
  redirect("/login?password-changed=1");
}
