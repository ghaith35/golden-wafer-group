import { prisma } from "@/lib/db";
import { algiersDayKey, algiersDayRange } from "@/lib/tournees/days";

export function ticketBalance(total: unknown, paid: unknown) {
  return Math.max(0, Math.round((Number(total) - Number(paid)) * 100) / 100);
}

// Materialize expired balances before serving staff requests. Claim each
// ticket and post its remaining balance atomically so parallel requests
// cannot book the same debt twice.
export async function postExpiredTicketDebt(companyId: string, now = new Date()) {
  const beforeToday = algiersDayRange(now).gte;
  const where = {
    companyId,
    sameDayPaymentPending: true,
    status: "DELIVERED" as const,
    date: { lt: beforeToday },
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

export async function collectSameDayTicketPayment(
  companyId: string, id: string, userId: string | undefined, expectedPaid: number, payment: number,
) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.sale.findFirst({
      where: {
        companyId, id, kind: "TICKET", channel: "VAN", status: "DELIVERED",
        date: algiersDayRange(now),
        location: { kind: "VAN" },
        ...(userId ? { OR: [{ createdById: userId }, { location: { userId } }] } : {}),
      },
      select: { paid: true, total: true, locationId: true, sameDayPaymentPending: true },
    });
    if (!ticket) throw Object.assign(new Error("not_found"), { status: 404 });
    const next = Math.round((expectedPaid + payment) * 100) / 100;
    if (Number(ticket.paid) === next) return { paid: next };
    if (!ticket.sameDayPaymentPending || Number(ticket.paid) !== expectedPaid) {
      throw Object.assign(new Error("order_changed"), { status: 409 });
    }
    const due = ticketBalance(ticket.total, ticket.paid);
    if (payment > due) throw Object.assign(new Error("overpayment"), { status: 400 });
    const saved = await tx.sale.updateMany({
      where: { id, companyId, status: "DELIVERED", sameDayPaymentPending: true, paid: ticket.paid, total: ticket.total },
      data: { paid: next },
    });
    if (!saved.count) throw Object.assign(new Error("order_changed"), { status: 409 });
    // A same-day collection can arrive after the admin closes the cash sheet.
    // The closed summary must reflect that cash as well as the live ticket.
    if (ticket.locationId) {
      const [year, month, day] = algiersDayKey(now).split("-").map(Number);
      await tx.dailyClose.updateMany({
        where: { companyId, vanId: ticket.locationId, date: new Date(year, month - 1, day), status: "CLOSED" },
        data: { collected: { increment: payment }, dueTotal: { decrement: payment }, difference: { decrement: payment } },
      });
    }
    return { paid: next };
  });
}
