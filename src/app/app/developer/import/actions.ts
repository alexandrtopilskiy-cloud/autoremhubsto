"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/platform-access";
import { OFFLINE_READ_ONLY_MESSAGE, UserError, isOfflineReadOnlyError } from "@/lib/errors";
import { importAutodealerEmployees, type EmployeeImportReport } from "@/lib/services/autodealer-employees";

export type EmployeeImportState = { error?: string; report?: EmployeeImportReport } | undefined;

export async function importEmployeesAction(_: EmployeeImportState, fd: FormData): Promise<EmployeeImportState> {
  const session = await requirePlatformAdmin();
  if (session.cloudReadOnly) return { error: OFFLINE_READ_ONLY_MESSAGE };
  const companyId = fd.get("companyId");
  if (typeof companyId !== "string" || !companyId) return { error: "Выберите СТО" };
  const file = fd.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Выберите файл сотрудников .json" };
  if (file.size > 2 * 1024 * 1024) return { error: "Файл больше 2 МБ" };
  try {
    const report = await importAutodealerEmployees(companyId, Buffer.from(await file.arrayBuffer()), fd.get("mode") === "save");
    if (report.saved) revalidatePath("/app/staff");
    return { report };
  } catch (e) {
    if (e instanceof UserError) return { error: e.message };
    if (isOfflineReadOnlyError(e)) return { error: OFFLINE_READ_ONLY_MESSAGE };
    throw e;
  }
}
