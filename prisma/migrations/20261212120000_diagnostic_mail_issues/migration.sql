CREATE TABLE "DiagnosticMailIssue" (
 "id" TEXT NOT NULL,
 "mailboxId" TEXT NOT NULL,
 "uidValidity" TEXT NOT NULL,
 "uid" BIGINT NOT NULL,
 "errorCode" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DiagnosticMailIssue_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DiagnosticMailIssue_mailboxId_uidValidity_uid_key" ON "DiagnosticMailIssue"("mailboxId","uidValidity","uid");
ALTER TABLE "DiagnosticMailIssue" ADD CONSTRAINT "DiagnosticMailIssue_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "DiagnosticMailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
