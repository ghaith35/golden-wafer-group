ALTER TABLE "stores" ADD COLUMN "requireTourCompletion" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "closed_visits" ADD COLUMN "tourneeId" TEXT;
CREATE INDEX "closed_visits_tourneeId_customerId_idx" ON "closed_visits"("tourneeId", "customerId");
