-- Extend the production projection to the paid/closed ARH stage.
-- Existing completed orders remain at stage 7 until payment is acknowledged.
ALTER TABLE "ArhProduction"
  DROP CONSTRAINT "ArhProduction_stage_check",
  DROP CONSTRAINT "ArhProduction_order_check",
  ADD CONSTRAINT "ArhProduction_stage_check" CHECK ("stage" IN (4, 5, 6, 7, 10)),
  ADD CONSTRAINT "ArhProduction_order_check" CHECK (("stage" IN (7, 10)) = ("orderId" IS NOT NULL));
