ALTER TABLE "sales" ADD COLUMN "salesVanId" TEXT, ADD COLUMN "deliveredById" TEXT;
CREATE INDEX "sales_companyId_salesVanId_date_idx" ON "sales"("companyId", "salesVanId", "date");

-- Historical orders may already have been reassigned to the dispatch van.
-- Recover the sales van from the original pre-vendor's van assignment.
UPDATE "sales" AS o
SET "salesVanId" = v.id
FROM "users" AS u
JOIN "stores" AS v ON v."userId" = u.id AND v."companyId" = u."companyId" AND v.kind = 'VAN'
WHERE o.kind = 'ORDER' AND o."createdById" = u.id
  AND o."companyId" = u."companyId" AND u.role = 'Vendeur';

UPDATE "sales" AS d
SET "salesVanId" = o."salesVanId",
    "createdById" = COALESCE(o."createdById", d."createdById"),
    "deliveredById" = COALESCE(
      CASE WHEN d."createdById" <> o."createdById" THEN d."createdById" END,
      (SELECT device."userId" FROM "sync_ops" AS op
       JOIN "devices" AS device ON device.id = op."deviceId" AND device."companyId" = d."companyId"
       WHERE op."companyId" = d."companyId" AND op."opId" = d."opId"
         AND op.kind = 'order-deliver' AND op.status = 'APPLIED' AND op."resultId" = d.id)
    )
FROM "sales" AS o
WHERE d.kind = 'DELIVERY' AND o.kind = 'ORDER' AND d."sourceId" = o.id AND d."companyId" = o."companyId";

UPDATE "sales" AS i
SET "salesVanId" = d."salesVanId", "createdById" = COALESCE(d."createdById", i."createdById"),
    "deliveredById" = d."deliveredById"
FROM "sales" AS d
WHERE i.kind = 'INVOICE' AND d.kind = 'DELIVERY' AND i."sourceId" = d.id AND i."companyId" = d."companyId";
