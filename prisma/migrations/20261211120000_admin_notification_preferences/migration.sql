ALTER TABLE "admin_notifications" ADD COLUMN "suppressed" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "admin_notification_mutes" (
    "companyId" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "kind" TEXT NOT NULL,
    CONSTRAINT "admin_notification_mutes_pkey" PRIMARY KEY ("companyId", "role", "kind"),
    CONSTRAINT "admin_notification_mutes_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
