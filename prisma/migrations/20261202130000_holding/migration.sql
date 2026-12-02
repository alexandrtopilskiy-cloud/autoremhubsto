CREATE TABLE "Holding" (
  "id" TEXT PRIMARY KEY,
  "ownerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "Holding_ownerId_key" ON "Holding"("ownerId");

ALTER TABLE "Company" ADD COLUMN "holdingId" TEXT REFERENCES "Holding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Company" ADD COLUMN "branchPrefix" TEXT;
ALTER TABLE "Company" ADD CONSTRAINT "Company_holding_prefix_check"
  CHECK (("holdingId" IS NULL AND "branchPrefix" IS NULL)
    OR ("holdingId" IS NOT NULL AND "branchPrefix" IS NOT NULL AND "branchPrefix" ~ '^[A-Z0-9]{2,8}$'));
CREATE UNIQUE INDEX "Company_holdingId_branchPrefix_key" ON "Company"("holdingId", "branchPrefix");

ALTER TABLE "Employee" ADD COLUMN "holdingStaffKey" TEXT, ADD COLUMN "holdingUnassignedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "Employee_companyId_holdingStaffKey_key" ON "Employee"("companyId", "holdingStaffKey");
ALTER TABLE "Organization" ADD COLUMN "holdingEntityKey" TEXT;
