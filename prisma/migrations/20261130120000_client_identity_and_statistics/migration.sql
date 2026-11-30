ALTER TABLE "Client"
  ADD COLUMN "personLastName" TEXT,
  ADD COLUMN "personFirstName" TEXT,
  ADD COLUMN "personMiddleName" TEXT,
  ADD COLUMN "legalForm" TEXT,
  ADD COLUMN "registeredName" TEXT;

CREATE TABLE "ClientStatsPreference" (
  "membershipId" TEXT NOT NULL,
  "columns" TEXT[] NOT NULL,
  CONSTRAINT "ClientStatsPreference_pkey" PRIMARY KEY ("membershipId"),
  CONSTRAINT "ClientStatsPreference_membershipId_fkey"
    FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
