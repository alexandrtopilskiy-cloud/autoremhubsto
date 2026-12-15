CREATE TABLE "ArhConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "companyId" TEXT NOT NULL UNIQUE,
    "connectionId" UUID NOT NULL UNIQUE,
    "remoteOrganizationId" TEXT NOT NULL UNIQUE,
    "incomingTokenHash" VARCHAR(64) NOT NULL UNIQUE,
    "outgoingToken" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ArhConnection_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "ArhPairingCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "companyId" TEXT NOT NULL,
    "codeHash" VARCHAR(64) NOT NULL UNIQUE,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArhPairingCode_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ArhPairingCode_companyId_expiresAt_idx" ON "ArhPairingCode"("companyId", "expiresAt");
