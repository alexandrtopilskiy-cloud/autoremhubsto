CREATE TABLE "ArhWorkGroupMapping" (
    "companyId" TEXT NOT NULL,
    "remoteGroupCode" TEXT NOT NULL,
    "remoteGroupName" TEXT NOT NULL,
    "workGroupId" TEXT NOT NULL,
    CONSTRAINT "ArhWorkGroupMapping_pkey" PRIMARY KEY ("companyId", "remoteGroupCode", "remoteGroupName"),
    CONSTRAINT "ArhWorkGroupMapping_companyId_workGroupId_fkey" FOREIGN KEY ("companyId", "workGroupId") REFERENCES "WorkGroup"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ArhWorkGroupMapping_companyId_workGroupId_idx" ON "ArhWorkGroupMapping"("companyId", "workGroupId");
