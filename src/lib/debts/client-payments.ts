import type { Prisma } from "@prisma/client";
import { money2 } from "@/lib/employees/payroll";
import { clientDebtDocuments } from "./client-documents";

export async function recordClientPayment(
  tx: Prisma.TransactionClient,
  data: Omit<Prisma.VersementUncheckedCreateInput, "kind" | "clientId" | "amount"> & { clientId: string; amount: number },
  scope?: Prisma.CustomerWhereInput,
) {
  const { companyId, clientId, amount, opId } = data;
  const changed = await tx.customer.updateMany({
    where: { ...scope, id: clientId, companyId, balance: { gte: amount } },
    data: { balance: { decrement: amount } },
  });
  if (!changed.count) {
    const prior = opId && await tx.versement.findUnique({
      where: { companyId_opId: { companyId, opId } },
    });
    if (prior && prior.kind === "CLIENT_PAYMENT" && prior.clientId === clientId && Number(prior.amount) === amount) {
      return { payment: prior, applied: [], replay: true };
    }
    throw Object.assign(new Error("overpayment"), { status: 409 });
  }

  const client = await tx.customer.findUniqueOrThrow({ where: { id: clientId }, select: { balance: true } });
  const docs = await clientDebtDocuments(tx, companyId, clientId, money2(Number(client.balance) + amount));
  const payment = await tx.versement.create({ data: { ...data, kind: "CLIENT_PAYMENT" } });
  const applied: { saleId: string; number: string; amount: number }[] = [];
  const allocations: Prisma.ClientPaymentAllocationCreateManyInput[] = [];
  let remaining = amount;
  for (const doc of docs) {
    if (remaining <= 0) break;
    const share = Math.min(remaining, doc.due);
    if (share === 0) continue;
    allocations.push({ saleId: doc.saleId, paymentId: payment.id, amount: share });
    applied.push({ saleId: doc.id, number: doc.number, amount: share });
    remaining = money2(remaining - share);
  }
  if (allocations.length) await tx.clientPaymentAllocation.createMany({ data: allocations });
  return { payment, applied, replay: false };
}

// Account collections and document changes serialize on the customer row.
export async function assertSaleDebtCanChange(
  tx: Prisma.TransactionClient,
  sale: { id: string; companyId: string; clientId: string },
  newDue: number,
) {
  const { id, companyId, clientId } = sale;
  await tx.$executeRaw`UPDATE "customers" SET "balance" = "balance" WHERE "id" = ${clientId} AND "companyId" = ${companyId}`;
  const client = await tx.customer.findUniqueOrThrow({ where: { id: clientId }, select: { balance: true } });
  const docs = await clientDebtDocuments(tx, companyId, clientId, Number(client.balance));
  const accountPaid = docs.find((document) => document.saleId === id)?.accountPaid ?? 0;
  if (newDue < accountPaid) throw Object.assign(new Error("debt_payment_allocated"), { status: 409 });
}
