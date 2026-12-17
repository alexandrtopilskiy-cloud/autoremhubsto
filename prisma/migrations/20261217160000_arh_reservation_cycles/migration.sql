-- A request may reserve again after release. Keep all released reservations,
-- appointments and commands; never allow two live cycles for one connection/request.
BEGIN;
CREATE UNIQUE INDEX "ArhReservation_active_request_key"
  ON "ArhReservation"("companyId", "connectionId", "requestId")
  WHERE "state" IN ('HELD', 'CONFIRMED');
CREATE UNIQUE INDEX "ArhReservation_request_revision_key"
  ON "ArhReservation"("companyId", "connectionId", "requestId", "requestRevision");
DROP INDEX "ArhReservation_companyId_connectionId_requestId_key";
COMMIT;
