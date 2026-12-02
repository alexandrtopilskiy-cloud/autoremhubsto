"use server";

import { revalidatePath } from "next/cache";
import { fields, run, type FormState } from "@/lib/actions";
import { requireSession } from "@/lib/auth";
import { OFFLINE_READ_ONLY_MESSAGE, UserError } from "@/lib/errors";
import { isLocalRuntime } from "@/lib/local-runtime";
import { assignHoldingEmployee, createHolding, createHoldingBranch } from "@/lib/services/holding";

async function changeHolding(change: (companyId: string, userId: string) => Promise<unknown>) {
  const session = await requireSession();
  const result = await run(async () => {
    if (isLocalRuntime() || session.role !== "OWNER") throw new UserError("Управление холдингом доступно владельцу СТО");
    if (session.cloudReadOnly) throw new UserError(OFFLINE_READ_ONLY_MESSAGE);
    await change(session.companyId, session.userId);
  });
  if (result?.ok) revalidatePath("/app", "layout");
  return result;
}

export async function createHoldingAction(_: FormState, fd: FormData) {
  return changeHolding((companyId, userId) => createHolding(companyId, userId, fields(fd)));
}

export async function createHoldingBranchAction(_: FormState, fd: FormData) {
  return changeHolding((companyId, userId) => createHoldingBranch(companyId, userId, fields(fd)));
}

export async function assignHoldingEmployeeAction(employeeId: string, _: FormState, fd: FormData) {
  return changeHolding((companyId, userId) =>
    assignHoldingEmployee(companyId, userId, employeeId, fd.getAll("branchId").map(String)));
}
