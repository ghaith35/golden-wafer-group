import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { notifyPayment } from "@/lib/notifications/service";
import { clientDebtDocuments } from "@/lib/debts/client-documents";
import { algiersDayKey, algiersDayRange } from "@/lib/tournees/days";

export function ticketBalance(total: unknown, paid: unknown) {
  return Math.max(0, Math.round((Number(total) - Number(paid)) * 100) / 100);
}

// Move tickets saved under the old end-of-day rule into the debt ledger.
// Claim and post each ticket atomically so its debt is only added once.
export async function postPendingTicketDebt(companyId: string) {
  const where = {
    companyId,
    sameDayPaymentPending: true,
    status: "DELIVERED" as const,
  };
  const tickets = await prisma.sale.findMany({
    where,
    select: { id: true, clientId: true, total: true, paid: true },
  });
  for (const ticket of tickets) {
    const clientId = ticket.clientId;
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.sale.updateMany({
        where: { ...where, id: ticket.id, clientId, total: ticket.total, paid: ticket.paid },
        data: { sameDayPaymentPending: false },
      });
      const due = ticketBalance(ticket.total, ticket.paid);
      if (claimed.count && clientId && due > 0) {
        await tx.customer.update({ where: { id: clientId }, data: { balance: { increment: due } } });
      }
    });
  }
}

export async function ticketDebtDue(
  db: Pick<Prisma.TransactionClient, "sale">, companyId: string, clientId: string, ticketId: string, balance: number,
) {
  if (balance <= 0) return 0;
  const documents = await clientDebtDocuments(db, companyId, clientId, balance);
  return documents.find((document) => document.id === ticketId)?.due ?? 0;
}

export async function collectSameDayTicketPayment(
  companyId: string, id: string, userId: string | undefined, expectedPaid: number, payment: number,
) {
  const now = new Date();
  const where = {
    companyId, id, kind: "TICKET" as const, channel: "VAN" as const, status: "DELIVERED" as const,
    date: algiersDayRange(now), sameDayPaymentPending: false,
    location: { kind: "VAN" as const },
    ...(userId ? { OR: [{ createdById: userId }, { location: { userId } }] } : {}),
  };
  const sale = await prisma.sale.findFirst({ where, select: { clientId: true } });
  if (!sale?.clientId) throw Object.assign(new Error("not_found"), { status: 404 });
  const { clientId } = sale;
  return prisma.$transaction(async (tx) => {
    // Match the ticket edit lock order before checking the account balance.
    await tx.$executeRaw`UPDATE "sales" SET "paid" = "paid" WHERE "id" = ${id} AND "companyId" = ${companyId}`;
    await tx.$executeRaw`UPDATE "customers" SET "balance" = "balance" WHERE "id" = ${clientId}`;
    const ticket = await tx.sale.findFirst({
      where: { ...where, clientId },
      select: { paid: true, total: true, locationId: true, tourneeId: true, updatedAt: true },
    });
    if (!ticket) throw Object.assign(new Error("not_found"), { status: 404 });
    const next = Math.round((expectedPaid + payment) * 100) / 100;
    if (Number(ticket.paid) !== next && Number(ticket.paid) !== expectedPaid) {
      throw Object.assign(new Error("order_changed"), { status: 409 });
    }

    const client = await tx.customer.findUniqueOrThrow({ where: { id: clientId }, select: { balance: true } });
    const due = await ticketDebtDue(tx, companyId, clientId, id, Number(client.balance));
    if (Number(ticket.paid) === next) return { paid: next, remaining: due };
    if (payment > due) throw Object.assign(new Error("overpayment"), { status: 400 });
    const saved = await tx.sale.updateMany({
      where: { id, companyId, status: "DELIVERED", paid: ticket.paid, total: ticket.total, updatedAt: ticket.updatedAt },
      data: { paid: next },
    });
    if (!saved.count) throw Object.assign(new Error("order_changed"), { status: 409 });
    await tx.customer.update({ where: { id: clientId }, data: { balance: { decrement: payment } } });
    // A same-day collection can arrive after the admin closes the cash sheet.
    // The closed summary must reflect that cash as well as the live ticket.
    if (ticket.locationId) {
      const [year, month, day] = algiersDayKey(now).split("-").map(Number);
      await tx.dailyClose.updateMany({
        where: { companyId, vanId: ticket.locationId, date: new Date(year, month - 1, day), status: "CLOSED" },
        data: { collected: { increment: payment }, dueTotal: { decrement: payment }, difference: { decrement: payment } },
      });
    }
    if (userId) await notifyPayment(tx, companyId, `facture:${id}:${next}`, userId, clientId, payment, now, ticket.tourneeId ?? undefined);
    return { paid: next, remaining: ticketBalance(due, payment) };
  });
}
