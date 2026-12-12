import { requestOperationId } from "@/lib/sync/validation";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { containsInsensitive } from "@/lib/search";
import { recordClientPayment } from "@/lib/debts/client-payments";
import { reconcileClientDebtDocuments } from "@/lib/debts/client-documents";
import { getSession } from "@/lib/auth/session";
import { ensureSeasonFor } from "@/lib/docs/sequences";
import { debtStatus, type DebtStatus } from "@/lib/debts";
import { dayBounds } from "@/lib/livreur/day-access";
import { vanClientSectors } from "@/lib/livreur/van-clients";
import { parseDay, todaySlug } from "@/app/[locale]/(app)/livreur/_days";

/// Khiata-style client debt ledger. Docs in scope: delivered/invoiced
/// DELIVERY, TICKET and INVOICE sales (orders/drafts/cancelled never owe).
/// Customer.balance stays the source of truth; per-doc paid/total give the
/// status. Legacy balances without open docs still show (payable as a plain
/// versement).
const OPEN_KINDS = ["DELIVERY", "TICKET", "INVOICE"] as const;
const OPEN_STATUS = ["DELIVERED", "INVOICED"] as const;

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sp = new URL(req.url).searchParams;
  const status = sp.get("status") as DebtStatus | null;
  const search = sp.get("search")?.trim() ?? "";
  const vanId = sp.get("vanId");
  const { companyId } = session;

  if (vanId && !await prisma.store.findFirst({
    where: { id: vanId, companyId, kind: "VAN", isActive: true },
    select: { id: true },
  })) return NextResponse.json({ rows: [] });

  const customers = await prisma.customer.findMany({
    where: {
      companyId,
      isActive: true,
      ...(vanId ? { secteur: vanClientSectors(companyId, vanId, dayBounds(parseDay(todaySlug())!)) } : {}),
      ...(search
        ? { OR: [{ name: containsInsensitive(search) }, { code: containsInsensitive(search) }, { phone: { contains: search } }] }
        : {}),
    },
    select: {
      id: true, code: true, name: true, phone: true, gpsLat: true, gpsLng: true, balance: true, creditLimit: true,
      sales: {
        where: { kind: { in: [...OPEN_KINDS] as never[] }, status: { in: [...OPEN_STATUS] as never[] } },
        select: {
          id: true, number: true, kind: true, status: true, total: true, paid: true, date: true,
          sourceId: true, sameDayPaymentPending: true,
          paymentAllocations: { select: { amount: true } },
        },
        orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      },
      versements: {
        where: { kind: "CLIENT_PAYMENT" },
        select: { date: true },
        orderBy: { date: "desc" },
        take: 1,
      },
    },
    orderBy: { balance: "desc" },
    take: 1000,
  });

  const rows = customers
    .map((c) => {
      const balance = Math.max(0, Number(c.balance));
      const linkedInvoices = new Map<string, typeof c.sales>();
      for (const sale of c.sales) {
        if (sale.kind !== "INVOICE" || !sale.sourceId || sale.status !== "INVOICED") continue;
        const children = linkedInvoices.get(sale.sourceId) ?? [];
        children.unshift(sale);
        linkedInvoices.set(sale.sourceId, children);
      }
      const documents = c.sales.filter((sale) => sale.kind !== "INVOICE" || !sale.sourceId);
      const docsTotal = documents.reduce((sum, sale) => sum + Number(sale.total), 0);
      const openDocs = reconcileClientDebtDocuments(
        documents.filter((sale) => !sale.sameDayPaymentPending).map((sale) => ({
          ...sale, children: linkedInvoices.get(sale.id) ?? [],
        })),
        balance,
      ).filter((doc) => doc.due > 0).length;
      const total = Math.max(docsTotal, balance);
      const paid = Math.max(0, total - balance);
      const lastDoc = c.sales.length ? Math.max(...c.sales.map((x) => new Date(x.date).getTime())) : 0;
      const lastPay = c.versements.length ? new Date(c.versements[0].date).getTime() : 0;
      return {
        id: c.id,
        code: c.code,
        name: c.name,
        gpsLat: c.gpsLat == null ? null : Number(c.gpsLat),
        gpsLng: c.gpsLng == null ? null : Number(c.gpsLng),
        phone: c.phone ?? "",
        total,
        paid,
        balance,
        limit: Number(c.creditLimit),
        openDocs,
        status: debtStatus(balance, paid),
        lastActivity: Math.max(lastDoc, lastPay) || null,
      };
    })
    .filter((r) => r.balance > 1e-9 || r.total > 1e-9)
    .filter((r) => (!status ? true : r.status === status));

  return NextResponse.json({ rows });
}

const paySchema = z.object({
  clientId: z.string().min(1),
  amount: z.number().finite().positive().max(1e12).multipleOf(0.01),
  date: z.string().nullish(),
  notes: z.string().max(500).nullish(),
});

/// Record the collection separately from cash paid at the sale.
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const parsed = paySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
  const { clientId, amount } = parsed.data;
  const opId = requestOperationId(req);
  const companyId = session.companyId;
  const replay = async () => {
    if (!opId) return null;
    const payment = await prisma.versement.findUnique({ where: { companyId_opId: { companyId, opId } } });
    return payment?.kind === "CLIENT_PAYMENT" && payment.clientId === clientId && Number(payment.amount) === amount ? payment : null;
  };
  const date = parsed.data.date ? new Date(parsed.data.date) : new Date();
  if (Number.isNaN(date.getTime())) return NextResponse.json({ error: "bad_date" }, { status: 400 });

  try {
    const existing = await replay();
    if (existing) return NextResponse.json({ ok: true, versementId: existing.id, applied: [] }, { status: 201 });
    const season = await ensureSeasonFor(session.companyId, date);
    const { payment, applied } = await prisma.$transaction((tx) => recordClientPayment(tx, {
      companyId: session.companyId, clientId, seasonId: season.id, date, amount, opId, notes: parsed.data.notes ?? null,
    }));
    return NextResponse.json({ ok: true, versementId: payment.id, applied }, { status: 201 });
  } catch (e) {
    const existing = await replay();
    if (existing) return NextResponse.json({ ok: true, versementId: existing.id, applied: [] }, { status: 201 });
    const err = e as Error & { status?: number };
    return NextResponse.json({ error: err.message }, { status: err.status ?? 500 });
  }
}
