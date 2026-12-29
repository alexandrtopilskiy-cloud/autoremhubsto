-- Existing posted documents are deliberately left unchanged. Null value uses the historical rounded movement.
ALTER TYPE "StockMoveKind" ADD VALUE 'ISSUE';
ALTER TYPE "StockMoveKind" ADD VALUE 'RETURN';
ALTER TYPE "StockMoveKind" ADD VALUE 'PRODUCTION_CLOSE';
ALTER TABLE "StockMove" ADD COLUMN "value" DECIMAL(24,0);
ALTER TABLE "PartsRequestLine" ADD COLUMN "returnedQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
ADD COLUMN "issuedItemId" TEXT;
