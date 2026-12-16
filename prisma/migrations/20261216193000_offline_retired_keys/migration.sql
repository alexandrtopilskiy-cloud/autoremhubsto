CREATE TABLE "OfflineRetiredKey" (
  "companyId" TEXT NOT NULL,
  "publicKey" TEXT NOT NULL,
  "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OfflineRetiredKey_pkey" PRIMARY KEY ("companyId", "publicKey")
);
