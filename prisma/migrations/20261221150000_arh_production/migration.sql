ALTER TABLE "WorkOrderWork" ALTER COLUMN "normHours" TYPE DECIMAL(15,6), ALTER COLUMN "unitNormHours" TYPE DECIMAL(12,3), ALTER COLUMN "multiplicity" TYPE DECIMAL(12,3), ADD COLUMN "actualMinutes" INTEGER;
CREATE TABLE "ArhProduction" (
  "companyId" TEXT NOT NULL, "reservationId" TEXT NOT NULL, "stage" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL, "snapshot" JSONB NOT NULL, "localData" JSONB NOT NULL, "localRevision" INTEGER NOT NULL DEFAULT 0, "orderId" TEXT,
  CONSTRAINT "ArhProduction_pkey" PRIMARY KEY ("companyId","reservationId"),
  CONSTRAINT "ArhProduction_stage_check" CHECK ("stage" BETWEEN 4 AND 7),
  CONSTRAINT "ArhProduction_order_check" CHECK (("stage" = 7) = ("orderId" IS NOT NULL)),
  CONSTRAINT "ArhProduction_reservation_fkey" FOREIGN KEY ("companyId","reservationId") REFERENCES "ArhReservation"("companyId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ArhProduction_order_fkey" FOREIGN KEY ("companyId","orderId") REFERENCES "WorkOrder"("companyId","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ArhProduction_companyId_orderId_key" ON "ArhProduction"("companyId","orderId");
CREATE TABLE "ArhProductionReceipt" (
  "companyId" TEXT NOT NULL, "reservationId" TEXT NOT NULL, "commandId" UUID NOT NULL, "revision" INTEGER NOT NULL, "payloadHash" VARCHAR(64) NOT NULL, "receipt" JSONB NOT NULL,
  CONSTRAINT "ArhProductionReceipt_pkey" PRIMARY KEY ("companyId","reservationId","commandId"),
  CONSTRAINT "ArhProductionReceipt_production_fkey" FOREIGN KEY ("companyId","reservationId") REFERENCES "ArhProduction"("companyId","reservationId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ArhProductionReceipt_companyId_reservationId_revision_key" ON "ArhProductionReceipt"("companyId","reservationId","revision");

-- A completed ARH document cannot be reopened through ordinary order actions.
CREATE FUNCTION "protect_arh_production_order"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ArhProduction" WHERE "companyId" = OLD."companyId" AND "orderId" = OLD.id) AND
     (NEW.status IS DISTINCT FROM OLD.status OR NEW.stage IS DISTINCT FROM OLD.stage OR NEW."closedAt" IS DISTINCT FROM OLD."closedAt") THEN
    RAISE EXCEPTION 'Integrated ARH order is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "protect_arh_production_order_update" BEFORE UPDATE ON "WorkOrder" FOR EACH ROW EXECUTE FUNCTION "protect_arh_production_order"();
