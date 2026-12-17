CREATE TABLE "OfflineEmergencyReset" (
  "id" UUID NOT NULL,
  "companyId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reason" TEXT NOT NULL,
  "previousPhase" "OfflineReservePhase" NOT NULL,
  "previousLeaseUntil" TIMESTAMP(3),
  "previousShutdownId" UUID,
  "previousSyncId" TEXT,
  "hadCheckpoint" BOOLEAN NOT NULL,
  "deviceId" TEXT,
  "workstationName" TEXT,
  "retiredKeyCount" INTEGER NOT NULL,
  CONSTRAINT "OfflineEmergencyReset_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OfflineEmergencyReset_companyId_createdAt_idx"
  ON "OfflineEmergencyReset"("companyId", "createdAt");
