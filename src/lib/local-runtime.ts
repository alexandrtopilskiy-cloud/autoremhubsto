import type { Prisma } from "@prisma/client";

export function isLocalRuntime() {
  return process.env.STO_LOCAL_RUNTIME === "1";
}

export const LOCAL_ACCESS_COOKIE = "sto_local_access";

export async function localCheckpoint(db: Pick<Prisma.TransactionClient, "$queryRaw">, companyId: string) {
  const [row] = await db.$queryRaw<{ prefix: string | null; format: string | null }[]>`
    SELECT checkpoint->>'branchPrefix' AS prefix, checkpoint #>> '{snapshot,format}' AS format
    FROM "OfflineDesktopSync" WHERE "companyId" = ${companyId}
  `;
  return row;
}
