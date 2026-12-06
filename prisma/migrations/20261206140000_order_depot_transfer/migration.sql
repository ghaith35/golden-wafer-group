ALTER TABLE "transfers" ADD COLUMN "sourceOrderId" TEXT;
CREATE INDEX "transfers_companyId_sourceOrderId_idx" ON "transfers"("companyId", "sourceOrderId");
