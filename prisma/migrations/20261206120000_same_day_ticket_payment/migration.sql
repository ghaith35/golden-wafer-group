ALTER TABLE "sales" ADD COLUMN "sameDayPaymentPending" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "sales_companyId_sameDayPaymentPending_date_idx" ON "sales"("companyId", "sameDayPaymentPending", "date");
