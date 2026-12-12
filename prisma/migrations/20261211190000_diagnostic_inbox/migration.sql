CREATE TABLE "DiagnosticInbox" (
"id" TEXT NOT NULL PRIMARY KEY,
"companyId" TEXT NOT NULL,
"source" TEXT NOT NULL,
"sha256" TEXT NOT NULL,
"pdf" BYTEA NOT NULL,
"receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
"status" TEXT NOT NULL DEFAULT 'PENDING',
"documentId" TEXT,
"errorCode" TEXT,
CONSTRAINT "DiagnosticInbox_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "DiagnosticInbox_companyId_sha256_key" ON "DiagnosticInbox"("companyId","sha256");
CREATE INDEX "DiagnosticInbox_companyId_status_receivedAt_idx" ON "DiagnosticInbox"("companyId","status","receivedAt");
