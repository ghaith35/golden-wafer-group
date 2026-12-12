CREATE TABLE "client_payment_allocations" (
    "paymentId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    CONSTRAINT "client_payment_allocations_pkey" PRIMARY KEY ("paymentId", "saleId"),
    CONSTRAINT "client_payment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "versements"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "client_payment_allocations_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "client_payment_allocations_saleId_idx" ON "client_payment_allocations"("saleId");
