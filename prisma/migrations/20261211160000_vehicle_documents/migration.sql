CREATE UNIQUE INDEX "Vehicle_companyId_id_key" ON "Vehicle"("companyId","id");
CREATE TABLE "VehicleDocument" (
"id" TEXT NOT NULL PRIMARY KEY,
"companyId" TEXT NOT NULL,
"vehicleId" TEXT NOT NULL,
"workOrderId" TEXT,
"source" TEXT NOT NULL,
"equipmentResultId" TEXT,
"performedAt" TIMESTAMP(3),
"receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
"pdf" BYTEA NOT NULL,
"sha256" TEXT NOT NULL,
"rawText" TEXT,
"rawData" JSONB,
"parseStatus" TEXT NOT NULL DEFAULT 'PENDING',
"parserVersion" TEXT,
CONSTRAINT "VehicleDocument_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
CONSTRAINT "VehicleDocument_companyId_vehicleId_fkey" FOREIGN KEY ("companyId","vehicleId") REFERENCES "Vehicle"("companyId","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "VehicleDocument_equipmentResultId_key" ON "VehicleDocument"("equipmentResultId");
CREATE UNIQUE INDEX "VehicleDocument_companyId_vehicleId_sha256_key" ON "VehicleDocument"("companyId","vehicleId","sha256");
CREATE INDEX "VehicleDocument_companyId_vehicleId_performedAt_idx" ON "VehicleDocument"("companyId","vehicleId","performedAt");
INSERT INTO "VehicleDocument" ("id","companyId","vehicleId","workOrderId","source","equipmentResultId","receivedAt","pdf","sha256")
SELECT 'equipment-' || r."id", e."companyId", w."vehicleId", w."id", 'TECHNOVECTOR', r."id", r."createdAt", r."pdf", r."sha256"
FROM "EquipmentResult" r JOIN "EquipmentOrder" e ON e."id"=r."equipmentOrderId" JOIN "WorkOrder" w ON w."id"=e."workOrderId" JOIN "Vehicle" v ON v."id"=w."vehicleId" AND v."companyId"=e."companyId"
ON CONFLICT DO NOTHING;
