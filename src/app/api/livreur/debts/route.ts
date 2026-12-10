import { notifyPayment } from "@/lib/notifications/service";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { clientDebtDocuments } from "@/lib/debts/client-documents";
import { ensureSeasonFor } from "@/lib/docs/sequences";
import { dayBounds } from "@/lib/livreur/day-access";
import { vanDebtors } from "@/lib/livreur/van-clients";
import { operationIdSchema } from "@/lib/sync/validation";
import { algiersDayRange } from "@/lib/tournees/days";
import { pickCurrentTour } from "@/lib/tournees/day-tours";
import { getLivreurVan } from "@/app/[locale]/(app)/livreur/_data";
import { parseDay } from "@/app/[locale]/(app)/livreur/_days";

const paymentSchema = z.object({
  amount: z.number().finite().positive().max(1e12).multipleOf(0.01),
  opId: operationIdSchema,
});

async function scope(request: Request) {
  const session = await getSession();
  if (!session) return { error: "unauthorized", status: 401 } as const;
  if (session.role !== "Livreur" && session.role !== "Admin") return { error: "forbidden", status: 403 } as const;
  const params = new URL(request.url).searchParams;
  const clientId = params.get("clientId");
  const date = parseDay(params.get("day") ?? "");
  if (!clientId || !date) return { error: "validation_error", status: 400 } as const;
  const { companyId, userId } = session;
  const van = await getLivreurVan(companyId, userId);
  if (!van) return { error: "forbidden", status: 403 } as const;
  return { companyId, userId, sessionRole: session.role, clientId, vanId: van.id, where: { ...vanDebtors(companyId, van.id, dayBounds(date)), id: clientId } };
}

export async function GET(request: Request) {
  const access = await scope(request);
  if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
  const client = await prisma.customer.findFirst({ where: access.where, select: { balance: true } });
  if (!client) return NextResponse.json({ error: "no_balance" }, { status: 404 });
  const balance = Number(client.balance);
  return NextResponse.json({
    balance, documents: await clientDebtDocuments(prisma, access.companyId, access.clientId, balance),
  });
}

export async function POST(request: Request) {
  const access = await scope(request);
  if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
  const parsed = paymentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad_amount" }, { status: 400 });
  const { amount, opId } = parsed.data;
  const { companyId, clientId, vanId, where, sessionRole } = access;
  const receipt = async () => {
    const payment = await prisma.versement.findUnique({ where: { companyId_opId: { companyId, opId } } });
    return payment?.kind === "CLIENT_PAYMENT" && payment.clientId === clientId
      && payment.locationId === vanId && Number(payment.amount) === amount ? payment : null;
  };
  const result = async () => {
    const client = await prisma.customer.findFirst({ where: { id: clientId, companyId }, select: { balance: true } });
    const balance = Math.max(0, Number(client?.balance ?? 0));
    return NextResponse.json({
      balance, documents: balance > 0 ? await clientDebtDocuments(prisma, companyId, clientId, balance) : [],
    });
  };
  const client = await prisma.customer.findFirst({ where: { ...where, balance: undefined }, select: { balance: true } });
  if (!client) return NextResponse.json({ error: "no_balance" }, { status: 404 });
  if (await receipt()) return result();
  if (Number(client.balance) <= 0) {
    return NextResponse.json({ error: "no_balance" }, { status: 404 });
  }

  const date = new Date();
  const [season, tours] = await Promise.all([
    ensureSeasonFor(companyId, date),
    prisma.tournee.findMany({
      where: { companyId, locationId: vanId, date: algiersDayRange(date) },
      select: { id: true, slot: true, createdAt: true, startedAt: true, finishedAt: true, status: true },
    }),
  ]);
  try {
    const saved = await prisma.$transaction(async (tx) => {
      const changed = await tx.customer.updateMany({
        where: { ...where, balance: { gte: amount } },
        data: { balance: { decrement: amount } },
      });
      if (!changed.count) return false;
      const payment = await tx.versement.create({
        data: { companyId, clientId, locationId: vanId, tourneeId: pickCurrentTour(tours)?.id, seasonId: season.id, kind: "CLIENT_PAYMENT", date, amount, opId },
      });
      if (sessionRole !== "Admin") await notifyPayment(tx, companyId, payment.id, access.userId, clientId, amount, date, payment.tourneeId ?? undefined);
      return true;
    });
    if (saved || await receipt()) return result();
    return NextResponse.json({ error: "overpayment" }, { status: 409 });
  } catch (error) {
    if (await receipt()) return result();
    console.error("Driver debt collection failed", error);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
