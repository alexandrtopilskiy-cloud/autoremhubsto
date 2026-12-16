ALTER TABLE "OfflineDesktopSync" ADD COLUMN "shutdownId" UUID, ADD COLUMN "shutdownRequestedAt" TIMESTAMP(3);
ALTER TABLE "OfflineDesktopSync" DROP CONSTRAINT "OfflineDesktopSync_localMode_check";
ALTER TABLE "OfflineDesktopSync" ADD CONSTRAINT "OfflineDesktopSync_localMode_check" CHECK ("localMode" IN ('READY', 'EDIT', 'SENDING', 'DISABLED'));
CREATE OR REPLACE FUNCTION offline_assert_cloud_writable(tenant text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF tenant IS NULL OR current_setting('sto.platform_company', true) = tenant THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(tenant, 61123));
  IF EXISTS (SELECT 1 FROM "Company" WHERE id = tenant AND "platformBlockedAt" IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STO_OFFLINE_READ_ONLY';
  END IF;
  IF current_setting('sto.sync_company', true) = tenant THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM "OfflineReserve" WHERE "companyId" = tenant AND phase <> 'ONLINE')
    OR EXISTS (
      SELECT 1 FROM "OfflineDesktopSync" WHERE "companyId" = tenant AND (
        "localMode" IN ('READY', 'SENDING', 'DISABLED') OR
        ("localMode" IS NULL AND "leaseUntil" <= clock_timestamp() AT TIME ZONE 'UTC')
      )
    )
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STO_OFFLINE_READ_ONLY';
  END IF;
  UPDATE "OfflineWorkstation" SET "replicaVerifiedAt" = NULL
    WHERE "companyId" = tenant AND "replicaVerifiedAt" IS NOT NULL;
END;
$$;

