ALTER TABLE "Employee" ADD COLUMN "autodealerId" TEXT;
ALTER TABLE "Employee" ADD COLUMN "autodealerRoles" JSONB;
CREATE UNIQUE INDEX "Employee_companyId_autodealerId_key" ON "Employee"("companyId", "autodealerId");
