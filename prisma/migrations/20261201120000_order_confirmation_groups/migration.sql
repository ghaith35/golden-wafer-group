CREATE TABLE "order_confirmation_groups" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_confirmation_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_confirmation_groups_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "order_confirmation_groups_companyId_createdAt_idx" ON "order_confirmation_groups"("companyId", "createdAt");
