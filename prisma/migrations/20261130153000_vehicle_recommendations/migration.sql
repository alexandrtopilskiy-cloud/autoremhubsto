BEGIN;
-- CreateTable
CREATE TABLE "RecommendationDocument" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "managerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecommendationDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationLine" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "kind" "LineKind" NOT NULL,
    "name" TEXT NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "price" INTEGER NOT NULL DEFAULT 0,
    "discount" INTEGER NOT NULL DEFAULT 0,
    "discountSum" INTEGER,
    "workId" TEXT,
    "unitNormHours" DECIMAL(8,2),
    "multiplicity" DECIMAL(8,2),
    "executorPercent" INTEGER,
    "productId" TEXT,
    "article" TEXT,
    "brand" TEXT,
    "unit" TEXT,
    "cost" INTEGER,
    "comment" TEXT,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecommendationLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RecommendationDocument_vehicleId_key" ON "RecommendationDocument"("vehicleId");

-- CreateIndex
CREATE INDEX "RecommendationDocument_companyId_updatedAt_idx" ON "RecommendationDocument"("companyId", "updatedAt");

-- CreateIndex
CREATE INDEX "RecommendationDocument_companyId_managerId_idx" ON "RecommendationDocument"("companyId", "managerId");

-- CreateIndex
CREATE INDEX "RecommendationLine_documentId_kind_position_idx" ON "RecommendationLine"("documentId", "kind", "position");

-- CreateIndex
CREATE INDEX "RecommendationLine_workId_idx" ON "RecommendationLine"("workId");

-- CreateIndex
CREATE INDEX "RecommendationLine_productId_idx" ON "RecommendationLine"("productId");

-- AddForeignKey
ALTER TABLE "RecommendationDocument" ADD CONSTRAINT "RecommendationDocument_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationDocument" ADD CONSTRAINT "RecommendationDocument_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationDocument" ADD CONSTRAINT "RecommendationDocument_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationLine" ADD CONSTRAINT "RecommendationLine_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "RecommendationDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationLine" ADD CONSTRAINT "RecommendationLine_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationLine" ADD CONSTRAINT "RecommendationLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Keep the old table for installed replica v1 clients and unassigned historical rows.
-- Recover the vehicle from the source order only when it belongs to the same company.
CREATE TEMP TABLE "_VehicleRecommendationBackfill" ON COMMIT DROP AS
SELECT r.*, v.id AS "targetVehicle", m.id AS "targetManager"
FROM "Recommendation" r
LEFT JOIN "WorkOrder" o ON o.id = r."orderId" AND o."companyId" = r."companyId"
JOIN "Vehicle" v ON v.id = COALESCE(r."vehicleId", o."vehicleId") AND v."companyId" = r."companyId"
LEFT JOIN "Employee" m ON m.id = o."managerId" AND m."companyId" = r."companyId"
WHERE r.status = 'OPEN';

INSERT INTO "RecommendationDocument" (id, "companyId", "vehicleId", "managerId", "createdAt", "updatedAt")
SELECT 'legacy-' || "targetVehicle", "companyId", "targetVehicle",
       (array_agg("targetManager" ORDER BY "createdAt" DESC, id DESC) FILTER (WHERE "targetManager" IS NOT NULL))[1],
       min("createdAt"), max("createdAt")
FROM "_VehicleRecommendationBackfill"
GROUP BY "companyId", "targetVehicle";

INSERT INTO "RecommendationLine" (id, "documentId", kind, name, qty, price, comment, position, "createdAt")
SELECT id, 'legacy-' || "targetVehicle", kind, name, qty, price, comment,
       row_number() OVER (PARTITION BY "targetVehicle", kind ORDER BY "createdAt", id) - 1,
       "createdAt"
FROM "_VehicleRecommendationBackfill";

CREATE TRIGGER offline_guard_tenant_write BEFORE INSERT OR UPDATE OR DELETE ON "RecommendationDocument"
FOR EACH ROW EXECUTE FUNCTION offline_guard_tenant_write();

CREATE TRIGGER offline_guard_tenant_write BEFORE INSERT OR UPDATE OR DELETE ON "RecommendationLine"
FOR EACH ROW EXECUTE FUNCTION offline_guard_tenant_write('RecommendationDocument', 'documentId');

COMMIT;
