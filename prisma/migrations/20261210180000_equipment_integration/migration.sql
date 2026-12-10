CREATE TYPE "EquipmentOrderStatus" AS ENUM ('PENDING','SENT','WITHDRAWN','COMPLETED','NEEDS_REVIEW');
CREATE TYPE "EquipmentCommandKind" AS ENUM ('TEST','ADD','UPDATE','REMOVE','REPORT');
CREATE TYPE "EquipmentCommandStatus" AS ENUM ('PENDING','LEASED','SUCCEEDED','FAILED','NEEDS_REVIEW');

CREATE UNIQUE INDEX "WorkOrder_companyId_id_key" ON "WorkOrder"("companyId","id");

CREATE TABLE "EquipmentDevice" (
 "id" TEXT PRIMARY KEY,
 "companyId" TEXT NOT NULL,
 "name" TEXT NOT NULL,
 "kind" TEXT NOT NULL DEFAULT 'TECHNOVECTOR',
 "enabled" BOOLEAN NOT NULL DEFAULT false,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "agentTokenHash" TEXT,
 "agentLastSeenAt" TIMESTAMP(3),
 CONSTRAINT "EquipmentDevice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EquipmentDevice_companyId_id_key" ON "EquipmentDevice"("companyId","id");
CREATE UNIQUE INDEX "EquipmentDevice_agentTokenHash_key" ON "EquipmentDevice"("agentTokenHash");

CREATE TABLE "EquipmentOrder" (
 "id" TEXT PRIMARY KEY,
 "companyId" TEXT NOT NULL,
 "workOrderId" TEXT NOT NULL,
 "deviceId" TEXT NOT NULL,
 "externalId" UUID NOT NULL,
 "payload" JSONB NOT NULL,
 "status" "EquipmentOrderStatus" NOT NULL DEFAULT 'PENDING',
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "EquipmentOrder_companyId_workOrderId_fkey" FOREIGN KEY ("companyId","workOrderId") REFERENCES "WorkOrder"("companyId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "EquipmentOrder_companyId_deviceId_fkey" FOREIGN KEY ("companyId","deviceId") REFERENCES "EquipmentDevice"("companyId","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EquipmentOrder_workOrderId_key" ON "EquipmentOrder"("workOrderId");
CREATE UNIQUE INDEX "EquipmentOrder_externalId_key" ON "EquipmentOrder"("externalId");
CREATE UNIQUE INDEX "EquipmentOrder_companyId_workOrderId_key" ON "EquipmentOrder"("companyId","workOrderId");
CREATE INDEX "EquipmentOrder_companyId_status_idx" ON "EquipmentOrder"("companyId","status");

CREATE TABLE "EquipmentResult" (
 "id" TEXT PRIMARY KEY,
 "equipmentOrderId" TEXT NOT NULL,
 "pdf" BYTEA NOT NULL,
 "sha256" TEXT NOT NULL,
 "measurements" JSONB,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "EquipmentResult_equipmentOrderId_fkey" FOREIGN KEY ("equipmentOrderId") REFERENCES "EquipmentOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EquipmentResult_equipmentOrderId_key" ON "EquipmentResult"("equipmentOrderId");

CREATE TABLE "EquipmentCommand" (
 "id" TEXT PRIMARY KEY,
 "equipmentOrderId" TEXT NOT NULL,
 "kind" "EquipmentCommandKind" NOT NULL,
 "status" "EquipmentCommandStatus" NOT NULL DEFAULT 'PENDING',
 "payload" JSONB,
 "attempts" INTEGER NOT NULL DEFAULT 0,
 "leaseUntil" TIMESTAMP(3),
 "leaseToken" TEXT,
 "errorCode" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "EquipmentCommand_equipmentOrderId_fkey" FOREIGN KEY ("equipmentOrderId") REFERENCES "EquipmentOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "EquipmentCommand_equipmentOrderId_status_createdAt_idx" ON "EquipmentCommand"("equipmentOrderId","status","createdAt");
