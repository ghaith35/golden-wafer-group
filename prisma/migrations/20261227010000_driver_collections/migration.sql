ALTER TABLE "tournees" ADD COLUMN "startedById" TEXT;
ALTER TABLE "versements" ADD COLUMN "collectorId" TEXT;
CREATE INDEX "versements_companyId_collectorId_date_idx" ON "versements"("companyId", "collectorId", "date");
