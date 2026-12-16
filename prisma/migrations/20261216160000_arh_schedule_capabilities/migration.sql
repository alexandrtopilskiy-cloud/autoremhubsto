CREATE UNIQUE INDEX "Workplace_companyId_id_key" ON "Workplace"("companyId", "id");
CREATE UNIQUE INDEX "WorkGroup_companyId_id_key" ON "WorkGroup"("companyId", "id");

CREATE TABLE "WorkplaceCapability" (
    "companyId" TEXT NOT NULL,
    "workplaceId" TEXT NOT NULL,
    "workGroupId" TEXT NOT NULL,
    CONSTRAINT "WorkplaceCapability_pkey" PRIMARY KEY ("companyId", "workplaceId", "workGroupId"),
    CONSTRAINT "WorkplaceCapability_companyId_workplaceId_fkey" FOREIGN KEY ("companyId", "workplaceId") REFERENCES "Workplace"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkplaceCapability_companyId_workGroupId_fkey" FOREIGN KEY ("companyId", "workGroupId") REFERENCES "WorkGroup"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "WorkplaceCapability_companyId_workGroupId_idx" ON "WorkplaceCapability"("companyId", "workGroupId");

CREATE TABLE "ArhWorkMapping" (
    "companyId" TEXT NOT NULL,
    "remoteWorkTypeId" TEXT NOT NULL,
    "workGroupId" TEXT NOT NULL,
    CONSTRAINT "ArhWorkMapping_pkey" PRIMARY KEY ("companyId", "remoteWorkTypeId"),
    CONSTRAINT "ArhWorkMapping_companyId_workGroupId_fkey" FOREIGN KEY ("companyId", "workGroupId") REFERENCES "WorkGroup"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ArhWorkMapping_companyId_workGroupId_idx" ON "ArhWorkMapping"("companyId", "workGroupId");
