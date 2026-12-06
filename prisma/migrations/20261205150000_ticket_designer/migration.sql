ALTER TABLE "company_settings" ADD COLUMN "ticketDraft" TEXT,
  ADD COLUMN "ticketPublished" TEXT, ADD COLUMN "ticketRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sales" ADD COLUMN "receiptDesign" TEXT, ADD COLUMN "receiptOldDebt" DECIMAL(14,2);
CREATE TABLE "ticket_publications" (
  "companyId" TEXT NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL,
  "library" TEXT NOT NULL,
  PRIMARY KEY ("companyId", "revision")
);
