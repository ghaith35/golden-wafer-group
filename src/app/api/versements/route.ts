import { collectorTill } from "@/lib/cash/collector";
import { recordClientPayment } from "@/lib/debts/client-payments";
import { requestOperationId } from "@/lib/sync/validation";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { pickCurrentTour } from "@/lib/tournees/day-tours";
import { getSession } from "@/lib/auth/session";
import { versementSchema } from "@/lib/cash/validation";
import { ensureSeasonFor } from "@/lib/docs/sequences";

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sp = new URL(req.url).searchParams;
  const kind = sp.get("kind");
  const clientId = sp.get("clientId");
  const supplierId = sp.get("supplierId");
  const rows = await prisma.versement.findMany({
    where: {
      companyId: session.companyId,
      ...(kind ? { kind: kind as never } : {}),
      ...(clientId ? { clientId } : {}),
      ...(supplierId ? { supplierId } : {}),
    },
    include: {
      client: { select: { id: true, name: true, code: true, gpsLat: true, gpsLng: true } },
      supplier: { select: { id: true, name: true } },
      transfer: { select: { id: true, number: true } },
    },
    orderBy: { date: "desc" },
    take: 300,
  });
  return NextResponse.json(rows);
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const parsed = versementSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
  const d = parsed.data;
  const opId = requestOperationId(req);
  const companyId = session.companyId;
  const replay = async () => {
    if (!opId) return null;
    const row = await prisma.versement.findUnique({
      where: { companyId_opId: { companyId, opId } },
      include: { client: true, supplier: true },
    });
    return row?.kind === d.kind && row.clientId === (d.clientId ?? null)
      && row.supplierId === (d.supplierId ?? null) && Number(row.amount) === d.amount ? row : null;
  };
  if (d.kind === "CLIENT_PAYMENT" && !d.clientId) return NextResponse.json({ error: "client_required" }, { status: 400 });
  if (d.kind === "SUPPLIER_PAYMENT" && !d.supplierId) return NextResponse.json({ error: "supplier_required" }, { status: 400 });

  const date = d.date ? new Date(d.date) : new Date();
  if (Number.isNaN(date.getTime())) return NextResponse.json({ error: "bad_date" }, { status: 400 });

  try {
    const existing = await replay();
    if (existing) return NextResponse.json(existing, { status: 201 });
    const season = await ensureSeasonFor(session.companyId, date);
    const driverCollection = d.kind === "CLIENT_PAYMENT" && session.role !== "Admin";
    let locationId = driverCollection ? null : d.locationId ?? null;
    let tourneeId = driverCollection ? null : d.tourneeId ?? null;
    if (!driverCollection && !locationId && session.role !== "Admin") {
      const van = await prisma.store.findFirst({
        where: { companyId: session.companyId, kind: "VAN", isActive: true, userId: session.userId },
        select: { id: true },
      });
      locationId = van?.id ?? null;
    }
    if (locationId && !tourneeId) {
      const s = new Date(date);
      s.setHours(0, 0, 0, 0);
      const e = new Date(s);
      e.setDate(e.getDate() + 1);
      const tour = pickCurrentTour(
        await prisma.tournee.findMany({
          where: { companyId: session.companyId, locationId, date: { gte: s, lt: e } },
          select: { id: true, slot: true, createdAt: true, startedAt: true, finishedAt: true, status: true },
        }),
      );
      tourneeId = tour?.id ?? null;
    }
    // Body-supplied location/tournee must belong to this company.
    if (locationId) {
      const loc = await prisma.store.findFirst({ where: { id: locationId, companyId: session.companyId }, select: { id: true } });
      if (!loc) return NextResponse.json({ error: "bad_location" }, { status: 400 });
    }
    if (tourneeId) {
      const t = await prisma.tournee.findFirst({ where: { id: tourneeId, companyId: session.companyId }, select: { id: true } });
      if (!t) return NextResponse.json({ error: "bad_tournee" }, { status: 400 });
    }
    const row = await prisma.$transaction(async (tx) => {
      const data = { companyId, seasonId: season.id, locationId, tourneeId, amount: d.amount, date, notes: d.notes ?? null, opId };
      let paymentId: string;
      if (d.kind === "CLIENT_PAYMENT" && d.clientId) {
        const till = driverCollection ? await collectorTill(tx, companyId, session.userId, date) : {};
        const { payment } = await recordClientPayment(tx, { ...data, ...till, clientId: d.clientId });
        paymentId = payment.id;
      } else {
        const changed = await tx.supplier.updateMany({
          where: { id: d.supplierId!, companyId, balance: { gte: d.amount } },
          data: { balance: { decrement: d.amount } },
        });
        if (!changed.count) throw Object.assign(new Error("overpayment"), { status: 409 });
        const payment = await tx.versement.create({ data: { ...data, kind: "SUPPLIER_PAYMENT", supplierId: d.supplierId } });
        paymentId = payment.id;
      }
      return tx.versement.findUniqueOrThrow({
        where: { id: paymentId },
        include: { client: true, supplier: true },
      });
    });
    return NextResponse.json(row, { status: 201 });
  } catch (e) {
    const existing = await replay();
    if (existing) return NextResponse.json(existing, { status: 201 });
    const err = e as Error & { status?: number };
    return NextResponse.json({ error: err.message }, { status: err.status ?? 500 });
  }
}
