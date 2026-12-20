import type { Prisma } from "@prisma/client";
import { money2 } from "@/lib/employees/payroll";

type DebtDocumentRow = {
  id: string;
  number: string;
  kind: string;
  date: Date;
  total: unknown;
  paid: unknown;
  paymentAllocations: { amount: unknown }[];
  children: { id: string; number: string; kind: string; paid: unknown }[];
};

export const clientDebtSalesQuery = {
  where: { kind: { in: ["DELIVERY", "TICKET", "INVOICE"] }, status: { in: ["DELIVERED", "INVOICED"] } },
  select: {
    id: true, number: true, kind: true, status: true, total: true, paid: true, date: true,
    sourceId: true, sameDayPaymentPending: true,
    paymentAllocations: { select: { amount: true } },
  },
  orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
} satisfies Prisma.SaleFindManyArgs;

type ClientDebtSale = Prisma.SaleGetPayload<typeof clientDebtSalesQuery>;

export function reconcileClientSales(sales: ClientDebtSale[], balance: number) {
  const linkedInvoices = new Map<string, ClientDebtSale[]>();
  for (const sale of sales) {
    if (sale.kind !== "INVOICE" || !sale.sourceId || sale.status !== "INVOICED") continue;
    const children = linkedInvoices.get(sale.sourceId) ?? [];
    children.unshift(sale);
    linkedInvoices.set(sale.sourceId, children);
  }
  return reconcileClientDebtDocuments(sales
    .filter((sale) => !sale.sameDayPaymentPending && (sale.kind !== "INVOICE" || !sale.sourceId))
    .map((sale) => ({ ...sale, children: linkedInvoices.get(sale.id) ?? [] })), balance);
}

export async function clientDebtDocuments(db: Pick<Prisma.TransactionClient, "sale">, companyId: string, clientId: string, balance: number) {
  const sales = await db.sale.findMany({
    where: {
      companyId, clientId, sameDayPaymentPending: false, status: { in: ["DELIVERED", "INVOICED"] },
      OR: [{ kind: { in: ["DELIVERY", "TICKET"] } }, { kind: "INVOICE", sourceId: null }],
      total: { gt: db.sale.fields.paid },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true, number: true, kind: true, date: true, total: true, paid: true,
      paymentAllocations: { select: { amount: true } },
      children: {
        where: { companyId, clientId, kind: "INVOICE", status: "INVOICED" },
        select: { id: true, number: true, kind: true, paid: true },
        orderBy: [{ date: "desc" }, { id: "asc" }],
      },
    },
  });
  return reconcileClientDebtDocuments(sales, balance);
}

export function reconcileClientDebtDocuments(sales: DebtDocumentRow[], balance: number) {
  const open = sales.flatMap(({ id, number, kind, date, total, paid, children, paymentAllocations }) => {
    const recordedPaid = Math.max(Number(paid), ...children.map((invoice) => Number(invoice.paid)));
    const allocated = money2(paymentAllocations.reduce((sum, allocation) => sum + Number(allocation.amount), 0));
    const unallocatedDue = money2(Number(total) - recordedPaid);
    if (unallocatedDue <= 0) return [];
    const due = Math.max(0, money2(unallocatedDue - allocated));
    const invoice = children[0];
    return [{
      id: invoice?.id ?? id, saleId: id,
      number: invoice?.number ?? number, kind: invoice?.kind ?? kind, date: date.toISOString(),
      total: Number(total), paid: money2(recordedPaid + allocated), due, accountPaid: allocated,
    }];
  });
  // Account collections are versements, separate from cash received at sale.
  // Reconcile unallocated account credits against the oldest open documents.
  let credit = Math.max(0, money2(open.reduce((sum, document) => sum + document.due, 0) - balance));
  return open.map((document) => {
    const applied = Math.min(document.due, credit);
    credit = money2(credit - applied);
    return { ...document, paid: money2(document.paid + applied), accountPaid: money2(document.accountPaid + applied), due: money2(document.due - applied) };
  });
}
