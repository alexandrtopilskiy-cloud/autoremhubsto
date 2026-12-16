CREATE TABLE "OfflineDetachReceipt" (
  "shutdownId" UUID PRIMARY KEY,
  "companyId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "publicKey" TEXT NOT NULL,
  "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "OfflineDetachReceipt_companyId_idx" ON "OfflineDetachReceipt"("companyId");
