ALTER TABLE "Company" ADD COLUMN "platformBlockedAt" TIMESTAMP(3);
ALTER TABLE "Membership" ADD COLUMN "platformBlockedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "platformAdmin" BOOLEAN NOT NULL DEFAULT false;

-- Grant the privilege to the existing identity only. Registering the address
-- after this migration does not grant platform access.
UPDATE "User" SET "platformAdmin" = true WHERE "email" = 'top87_87@mail.ru';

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
        "localMode" IN ('READY', 'SENDING') OR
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

