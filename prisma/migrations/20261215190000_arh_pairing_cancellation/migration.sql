CREATE TABLE "ArhPairingCancellation" (
    "connectionId" UUID NOT NULL,
    "remoteOrganizationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArhPairingCancellation_pkey" PRIMARY KEY ("connectionId")
);
