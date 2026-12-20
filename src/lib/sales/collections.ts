import type { Prisma } from "@prisma/client";
import { clientDebtSalesQuery, reconcileClientSales } from "@/lib/debts/client-documents";
import { money2 } from "@/lib/employees/payroll";

type CollectionSale = {
  id: string;
  clientId: string | null;
  kind: string;
  status: string;
  sourceId: string | null;
  sameDayPaymentPending: boolean;
  total: unknown;
  paid: unknown;
};

function originalDue(sale: CollectionSale) {
  return Math.max(0, money2(Number(sale.total) - Number(sale.paid)));
}

function hasLedgerDebt(sale: CollectionSale) {
  return sale.clientId && !sale.sameDayPaymentPending &&
    (sale.status === "DELIVERED" || sale.status === "INVOICED") &&
    (sale.kind === "DELIVERY" || sale.kind === "TICKET" || sale.kind === "INVOICE") &&
    originalDue(sale) > 0;
}

// Reconcile against the client's entire debt history before filtering by sale
// date. Older documents may have absorbed unallocated account collections.
export async function saleOutstandingAmounts(
  db: Pick<Prisma.TransactionClient, "customer">, companyId: string, sales: CollectionSale[],
) {
  const clientIds = [...new Set(sales.filter(hasLedgerDebt).map((sale) => sale.clientId!))];
  const customers = clientIds.length ? await db.customer.findMany({
    where: { companyId, id: { in: clientIds } },
    select: { balance: true, sales: clientDebtSalesQuery },
  }) : [];

  const outstanding = new Map<string, number>();
  for (const customer of customers) {
    const documents = reconcileClientSales(customer.sales, Math.max(0, Number(customer.balance)));
    for (const document of documents) outstanding.set(document.saleId, document.due);
  }

  return new Map(sales.map((sale) => {
    const due = originalDue(sale);
    const documentId = sale.kind === "INVOICE" && sale.sourceId ? sale.sourceId : sale.id;
    return [sale.id, hasLedgerDebt(sale) ? Math.min(due, outstanding.get(documentId) ?? 0) : due];
  }));
}
