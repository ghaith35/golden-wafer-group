import { requestOperationId } from "@/lib/sync/validation";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { ticketSchema } from "@/lib/sales/validation";
import { createTicket } from "@/lib/sales/service";

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // Mandob (Vendeur): orders only — ticket creation is Admin/Livreur.
  if (session.role === "Vendeur") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = ticketSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
  const opId = requestOperationId(req);
  const existing = () => opId ? prisma.sale.findFirst({
    where: { companyId: session.companyId, opId, kind: "TICKET", createdById: session.userId },
    include: { lines: { include: { product: true } }, client: { include: { tier: true } }, location: true },
  }) : null;
  const replay = (row: NonNullable<Awaited<ReturnType<typeof existing>>>) => {
    const due = row.status === "DELIVERED" && !row.sameDayPaymentPending ? Number(row.total) - Number(row.paid) : 0;
    const newDebt = row.receiptOldDebt != null ? Number(row.receiptOldDebt) + due : row.client ? Number(row.client.balance) : null;
    return NextResponse.json({ ...row, oldDebt: newDebt === null ? null : newDebt - due, newDebt }, { status: 201 });
  };
  const prior = await existing();
  if (prior) return replay(prior);
  try {
    const row = await createTicket(session.companyId, session.userId, parsed.data, { opId, live: true });
    const oldDebt = row.receiptOldDebt == null ? null : Number(row.receiptOldDebt);
    const due = row.sameDayPaymentPending ? 0 : Number(row.total) - Number(row.paid);
    return NextResponse.json({ ...row, oldDebt, newDebt: oldDebt === null ? null : oldDebt + due }, { status: 201 });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") {
      const prior = await existing();
      if (prior) return replay(prior);
    }
    const err = e as Error & { status?: number };
    return NextResponse.json({ error: err.message }, { status: err.status ?? 500 });
  }
}
