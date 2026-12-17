-- Preserve initial operation identity for relocation; historical holds with
-- no original operation snapshot must fail closed instead of guessing identities.
ALTER TABLE "ArhReservation" ADD COLUMN "operationsSnapshot" JSONB;
ALTER TABLE "ArhReservationCommand" ADD COLUMN "routeBefore" JSONB, ADD COLUMN "routeAfter" JSONB;
ALTER TABLE "ArhReservationCommand" DROP CONSTRAINT "ArhReservationCommand_target_check";
ALTER TABLE "ArhReservationCommand" ADD CONSTRAINT "ArhReservationCommand_target_check" CHECK (
    "revision" >= 0 AND (
        ("target" IN ('CONFIRMED', 'RELEASED') AND "routeBefore" IS NULL AND "routeAfter" IS NULL)
        OR ("target" = 'HELD' AND "routeBefore" IS NOT NULL AND "routeAfter" IS NOT NULL
            AND jsonb_typeof("routeBefore") = 'object' AND jsonb_typeof("routeAfter") = 'object')
    )
);

-- A rebook may only move the exact linked NEW appointment from the old to
-- the new coordinates recorded in the latest HELD command. No general bypass,
-- no deletion, and no movement of confirmed/cancelled or unrelated entries.
CREATE OR REPLACE FUNCTION protect_arh_reservation_appointment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    reservation_state "ArhReservationState";
    has_command BOOLEAN;
    old_segment JSONB;
    new_segment JSONB;
    operation_id TEXT;
    current_route_matches BOOLEAN;
BEGIN
    SELECT r."state", c."commandId" IS NOT NULL,
           c."routeBefore"->'segments'->s."ordinal",
           c."routeAfter"->'segments'->s."ordinal",
           s."operationId", c."routeAfter" = r."routeSnapshot"
    INTO reservation_state, has_command, old_segment, new_segment, operation_id, current_route_matches
    FROM "ArhReservationSegment" s
    JOIN "ArhReservation" r ON r."companyId" = s."companyId" AND r."id" = s."reservationId"
    LEFT JOIN "ArhReservationCommand" c
        ON c."companyId" = r."companyId" AND c."connectionId" = r."connectionId"
        AND c."reservationId" = r."id" AND c."revision" = r."requestRevision" AND c."target" = r."state"
    WHERE s."companyId" = OLD."companyId" AND s."appointmentId" = OLD."id";

    IF FOUND THEN
        IF TG_OP = 'UPDATE' THEN
            IF has_command
                AND OLD."stage" = 'NEW' AND OLD."reason" = 'зарезервировано ARH'
                AND (to_jsonb(NEW) - 'stage' - 'reason') = (to_jsonb(OLD) - 'stage' - 'reason')
                AND (
                  (reservation_state = 'CONFIRMED' AND NEW."stage" = 'CONFIRMED' AND NEW."reason" = 'запись ARH')
                  OR (reservation_state = 'RELEASED' AND NEW."stage" = 'CANCELLED' AND NEW."reason" = 'резерв ARH снят')
                )
            THEN RETURN NEW;
            END IF;
            IF has_command AND reservation_state = 'HELD' AND current_route_matches
                AND OLD."stage" = 'NEW' AND OLD."reason" = 'зарезервировано ARH'
                AND old_segment->>'operationId' = operation_id AND new_segment->>'operationId' = operation_id
                AND OLD."workplaceId" = old_segment->>'workplaceId'
                AND NEW."workplaceId" = new_segment->>'workplaceId'
                AND OLD."startAt" = ((old_segment->>'start')::timestamptz AT TIME ZONE 'UTC')
                AND OLD."endAt" = ((old_segment->>'end')::timestamptz AT TIME ZONE 'UTC')
                AND NEW."startAt" = ((new_segment->>'start')::timestamptz AT TIME ZONE 'UTC')
                AND NEW."endAt" = ((new_segment->>'end')::timestamptz AT TIME ZONE 'UTC')
                AND ROW(OLD."workplaceId", OLD."startAt", OLD."endAt")
                    IS DISTINCT FROM ROW(NEW."workplaceId", NEW."startAt", NEW."endAt")
                AND (to_jsonb(NEW) - ARRAY['workplaceId','startAt','endAt']) =
                    (to_jsonb(OLD) - ARRAY['workplaceId','startAt','endAt'])
            THEN RETURN NEW;
            END IF;
        END IF;
        RAISE EXCEPTION 'ARH reservation appointment is managed by integration' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
