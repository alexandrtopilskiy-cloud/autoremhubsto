-- Replica formats 1/2 omit ARH reservation metadata. Until a compatible
-- format exists, the two modes must not coexist in the same tenant.
-- Use the same reserve advisory lock as the application and existing trigger.
CREATE FUNCTION arh_guard_reservation_offline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW."companyId", 61123));
    IF EXISTS (SELECT 1 FROM "OfflineWorkstation" WHERE "companyId" = NEW."companyId")
        OR EXISTS (SELECT 1 FROM "OfflineDesktopSync" WHERE "companyId" = NEW."companyId")
        OR EXISTS (SELECT 1 FROM "OfflineReserve" WHERE "companyId" = NEW."companyId" AND phase <> 'ONLINE')
    THEN
        RAISE EXCEPTION 'ARH reservation requires cloud-only station' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER arh_guard_reservation_offline
    BEFORE INSERT OR UPDATE OF "companyId" ON "ArhReservation"
    FOR EACH ROW EXECUTE FUNCTION arh_guard_reservation_offline();

CREATE FUNCTION arh_guard_offline_enrollment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW."companyId", 61123));
    IF EXISTS (SELECT 1 FROM "ArhReservation" WHERE "companyId" = NEW."companyId") THEN
        RAISE EXCEPTION 'ARH reservation history is incompatible with offline replica' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER arh_guard_workstation_enrollment
    BEFORE INSERT OR UPDATE OF "companyId" ON "OfflineWorkstation"
    FOR EACH ROW EXECUTE FUNCTION arh_guard_offline_enrollment();

CREATE TRIGGER arh_guard_desktop_enrollment
    BEFORE INSERT OR UPDATE OF "companyId" ON "OfflineDesktopSync"
    FOR EACH ROW EXECUTE FUNCTION arh_guard_offline_enrollment();

-- Merely appointing a reserve master (ONLINE, no PC) is allowed.
-- Recovery/deletion and returning to ONLINE are not blocked by this trigger.
CREATE TRIGGER arh_guard_offline_phase
    BEFORE INSERT OR UPDATE OF "phase", "companyId" ON "OfflineReserve"
    FOR EACH ROW WHEN (NEW.phase <> 'ONLINE')
    EXECUTE FUNCTION arh_guard_offline_enrollment();
