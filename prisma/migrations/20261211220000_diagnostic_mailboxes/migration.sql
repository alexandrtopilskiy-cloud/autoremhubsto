CREATE TABLE "DiagnosticMailbox" (
"id" TEXT PRIMARY KEY,
"companyId" TEXT NOT NULL REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
"host" TEXT NOT NULL,
"port" INTEGER NOT NULL DEFAULT 993,
"login" TEXT NOT NULL,
"encryptedPassword" TEXT NOT NULL,
"enabled" BOOLEAN NOT NULL DEFAULT false,
"intervalSeconds" INTEGER NOT NULL DEFAULT 60,
"uidValidity" TEXT,
"afterUid" BIGINT NOT NULL DEFAULT 0,
"lastCheckedAt" TIMESTAMP(3),
"lastError" TEXT
);
CREATE UNIQUE INDEX "DiagnosticMailbox_host_port_login_key" ON "DiagnosticMailbox"("host","port","login");
CREATE INDEX "DiagnosticMailbox_companyId_idx" ON "DiagnosticMailbox"("companyId");
CREATE TABLE "DiagnosticMailSource" (
"id" TEXT PRIMARY KEY,
"mailboxId" TEXT NOT NULL REFERENCES "DiagnosticMailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"name" TEXT NOT NULL,
"parser" TEXT NOT NULL,
"subjects" TEXT[] NOT NULL,
"senders" TEXT[] NOT NULL,
"enabled" BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX "DiagnosticMailSource_mailboxId_idx" ON "DiagnosticMailSource"("mailboxId");
