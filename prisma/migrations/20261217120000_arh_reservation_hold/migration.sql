-- No existing bookings are modified. ARH hold metadata is cloud-only.
CREATE UNIQUE INDEX "Appointment_companyId_id_key" ON "Appointment"("companyId", "id");
CREATE UNIQUE INDEX "ArhConnection_companyId_connectionId_key" ON "ArhConnection"("companyId", "connectionId");

CREATE TYPE "ArhReservationState" AS ENUM ('HELD', 'CONFIRMED', 'RELEASED');

CREATE TABLE "ArhReservation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "connectionId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "commandId" UUID NOT NULL,
    "requestRevision" INTEGER NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "state" "ArhReservationState" NOT NULL DEFAULT 'HELD',
    "routeSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArhReservation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ArhReservation_companyId_connectionId_fkey" FOREIGN KEY ("companyId", "connectionId") REFERENCES "ArhConnection"("companyId", "connectionId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ArhReservation_companyId_id_key" ON "ArhReservation"("companyId", "id");
CREATE UNIQUE INDEX "ArhReservation_companyId_connectionId_requestId_key" ON "ArhReservation"("companyId", "connectionId", "requestId");
CREATE UNIQUE INDEX "ArhReservation_companyId_connectionId_commandId_key" ON "ArhReservation"("companyId", "connectionId", "commandId");

CREATE TABLE "ArhReservationSegment" (
    "companyId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "operationId" VARCHAR(128) NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "appointmentId" TEXT NOT NULL,
    CONSTRAINT "ArhReservationSegment_pkey" PRIMARY KEY ("companyId", "reservationId", "operationId"),
    CONSTRAINT "ArhReservationSegment_companyId_reservationId_fkey" FOREIGN KEY ("companyId", "reservationId") REFERENCES "ArhReservation"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ArhReservationSegment_companyId_appointmentId_fkey" FOREIGN KEY ("companyId", "appointmentId") REFERENCES "Appointment"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ArhReservationSegment_companyId_reservationId_ordinal_key" ON "ArhReservationSegment"("companyId", "reservationId", "ordinal");
CREATE UNIQUE INDEX "ArhReservationSegment_companyId_appointmentId_key" ON "ArhReservationSegment"("companyId", "appointmentId");

-- Legacy writers may not edit, cancel, move or remove linked hold entries.
-- There is deliberately no bypass in this increment; future transition
-- implementation must add an authenticated, transactional lifecycle path.
CREATE FUNCTION protect_arh_reservation_appointment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ArhReservationSegment" s
        WHERE s."companyId" = OLD."companyId" AND s."appointmentId" = OLD."id") THEN
        RAISE EXCEPTION 'ARH reservation appointment is managed by integration' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER protect_arh_reservation_appointment
    BEFORE UPDATE OR DELETE ON "Appointment"
    FOR EACH ROW EXECUTE FUNCTION protect_arh_reservation_appointment();
