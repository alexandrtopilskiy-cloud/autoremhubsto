import { loadEnvConfig } from "@next/env";
import { beforeEach } from "vitest";

loadEnvConfig(process.cwd());
if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL не задан");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.ENCRYPTION_SECRET ||= 'test-only-encryption-secret-not-for-production';

beforeEach(async () => {
  const { prisma } = await import("@/lib/db");
  // Удаление компаний каскадом чистит все рабочие данные.
  await prisma.$transaction([prisma.arhPairingCancellation.deleteMany(), prisma.arhRevocationOutbox.deleteMany(), prisma.arhConnection.deleteMany(), prisma.offlineDesktopSync.deleteMany(), prisma.offlineWorkstation.deleteMany(), prisma.offlineReserve.deleteMany(), prisma.offlineDetachReceipt.deleteMany(), prisma.offlineRetiredKey.deleteMany(), prisma.company.deleteMany(), prisma.user.deleteMany()]);
});
