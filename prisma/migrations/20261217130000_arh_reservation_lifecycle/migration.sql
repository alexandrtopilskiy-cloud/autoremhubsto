-- Empty lifecycle journal; existing initial holds and appointments are unchanged.
CREATE UNIQUE INDEX "ArhReservation_companyId_connectionId_id_key" ON "ArhReservation"("companyId", "connectionId", "id");

CREATE TABLE "ArhReservationCommand" (
    "companyId" TEXT NOT NULL,
    "connectionId" UUID NOT NULL,
    "commandId" UUID NOT NULL,
    "reservationId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "target" "ArhReservationState" NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArhReservationCommand_pkey" PRIMARY KEY ("companyId", "connectionId", "commandId"),
    CONSTRAINT "ArhReservationCommand_target_check" CHECK ("target" IN ('CONFIRMED', 'RELEASED') AND "revision" >= 0),
    CONSTRAINT "ArhReservationCommand_companyId_connectionId_reservationId_fkey" FOREIGN KEY ("companyId", "connectionId", "reservationId") REFERENCES "ArhReservation"("companyId", "connectionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ArhReservationCommand_companyId_reservationId_revision_key" ON "ArhReservationCommand"("companyId", "reservationId", "revision");

-- Narrow transition only: journal + reservation state are written in the same
-- transaction before the appointments. No session flag or general write bypass.
CREATE OR REPLACE FUNCTION protect_arh_reservation_appointment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    reservation_state "ArhReservationState";
    has_command BOOLEAN;
BEGIN
    SELECT r."state", EXISTS (
        SELECT 1 FROM "ArhReservationCommand" c
        WHERE c."companyId" = r."companyId" AND c."connectionId" = r."connectionId"
          AND c."reservationId" = r."id" AND c."revision" = r."requestRevision" AND c."target" = r."state"
    ) INTO reservation_state, has_command
    FROM "ArhReservationSegment" s
    JOIN "ArhReservation" r ON r."companyId" = s."companyId" AND r."id" = s."reservationId"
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
        END IF;
        RAISE EXCEPTION 'ARH reservation appointment is managed by integration' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
