import { loadEnvConfig } from "@next/env";
import { beforeEach } from "vitest";

loadEnvConfig(process.cwd());
if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL не задан");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.ENCRYPTION_SECRET ||= 'test-only-encryption-secret-not-for-production';

beforeEach(async () => {
  const { prisma } = await import("@/lib/db");
  // Очистка только выделенной тестовой БД, включая состояния с запретом записи.
  await prisma.$executeRaw`TRUNCATE TABLE "Company", "User", "ArhPairingCancellation", "ArhRevocationOutbox", "OfflineDetachReceipt", "OfflineRetiredKey", "OfflineEmergencyReset" CASCADE`;
});
