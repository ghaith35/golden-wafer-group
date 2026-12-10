CREATE TABLE "admin_notifications" (
    "companyId" TEXT NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "href" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_notifications_pkey" PRIMARY KEY ("companyId","key")
);
CREATE INDEX "admin_notifications_companyId_createdAt_idx" ON "admin_notifications"("companyId", "createdAt");
CREATE TABLE "admin_notification_reads" (
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "key" TEXT NOT NULL,
    CONSTRAINT "admin_notification_reads_pkey" PRIMARY KEY ("companyId","userId","key"),
    FOREIGN KEY ("companyId", "key") REFERENCES "admin_notifications"("companyId", "key") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "admin_push_devices" (
    "token" TEXT NOT NULL,
    "companyId" TEXT NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "userId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "locale" TEXT NOT NULL,
    CONSTRAINT "admin_push_devices_pkey" PRIMARY KEY ("token")
);
CREATE INDEX "admin_push_devices_companyId_userId_idx" ON "admin_push_devices"("companyId", "userId");
CREATE TABLE "admin_push_deliveries" (
    "token" TEXT NOT NULL REFERENCES "admin_push_devices"("token") ON DELETE CASCADE ON UPDATE CASCADE,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "availableAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "admin_push_deliveries_pkey" PRIMARY KEY ("token", "companyId", "key"),
    FOREIGN KEY ("companyId", "key") REFERENCES "admin_notifications"("companyId", "key") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "admin_push_deliveries_availableAt_idx" ON "admin_push_deliveries"("availableAt");
CREATE INDEX "admin_push_deliveries_companyId_key_idx" ON "admin_push_deliveries"("companyId", "key");
