import type { Prisma } from "@prisma/client";
import { money2 } from "@/lib/employees/payroll";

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
      children: {
        where: { companyId, clientId, kind: "INVOICE", status: "INVOICED" },
        select: { id: true, number: true, kind: true, paid: true },
        orderBy: [{ date: "desc" }, { id: "asc" }],
      },
    },
  });
  const open = sales.flatMap(({ id, number, kind, date, total, paid, children }) => {
    const recordedPaid = Math.max(Number(paid), ...children.map((invoice) => Number(invoice.paid)));
    const due = money2(Number(total) - recordedPaid);
    if (due <= 0) return [];
    const invoice = children[0];
    return [{
      id: invoice?.id ?? id,
      number: invoice?.number ?? number, kind: invoice?.kind ?? kind, date: date.toISOString(),
      total: Number(total), paid: recordedPaid, due,
    }];
  });
  // Account collections are versements, separate from cash received at sale.
  // Reconcile unallocated account credits against the oldest open documents.
  let credit = Math.max(0, money2(open.reduce((sum, document) => sum + document.due, 0) - balance));
  return open.map((document) => {
    const applied = Math.min(document.due, credit);
    credit = money2(credit - applied);
    return { ...document, paid: money2(document.paid + applied), due: money2(document.due - applied) };
  });
}
