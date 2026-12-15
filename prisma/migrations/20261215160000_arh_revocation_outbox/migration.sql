CREATE TABLE "ArhRevocationOutbox" (
    "connectionId" UUID NOT NULL PRIMARY KEY,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "lastErrorCode" VARCHAR(64),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "ArhRevocationOutbox_due_idx" ON "ArhRevocationOutbox"("deliveredAt", "failedAt", "nextAttemptAt");
