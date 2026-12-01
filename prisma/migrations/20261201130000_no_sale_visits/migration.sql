ALTER TABLE "company_settings" ADD COLUMN "noSaleVisitReasons" TEXT NOT NULL DEFAULT '';
ALTER TABLE "closed_visits" ADD COLUMN "noSaleReason" TEXT;
