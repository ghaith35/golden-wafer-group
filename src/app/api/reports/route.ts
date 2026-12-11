import { salesVanFilter } from "@/lib/sales/attribution";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { aggregateVanReport, reportDay, type FleetVan, type VanDetail } from "@/lib/reports/vanReport";

const vanSelect = {
  id: true, name: true, matricule: true, isActive: true,
  user: { select: { fullName: true } },
} as const;

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role !== "Admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const sp = new URL(req.url).searchParams;
  const report = sp.get("report") ?? "vans";
  const companyId = session.companyId;
  const vanWhere = { companyId, kind: "VAN" as const };

  if (report === "vans") {
    const vans = await prisma.store.findMany({
      where: vanWhere,
      select: { id: true, name: true, matricule: true },
      orderBy: { name: "asc" },
    });
    return NextResponse.json(vans.map((v) => ({ ...v, matricule: v.matricule ?? "" })));
  }

  const from = sp.get("from");
  const to = sp.get("to");
  const start = from ? new Date(`${from}T00:00:00+01:00`) : null;
  const end = to ? new Date(`${to}T23:59:59.999+01:00`) : null;
  if ((from !== null || to !== null) && (!start || !end || !Number.isFinite(+start) || !Number.isFinite(+end)
    || reportDay.format(start) !== from || reportDay.format(end) !== to || start > end || +end - +start >= 366 * 86_400_000)) {
    return NextResponse.json({ error: "invalid_range" }, { status: 400 });
  }
  const date = start && end ? { gte: start, lte: end } : undefined;
  const kinds: ("DELIVERY" | "TICKET")[] = ["DELIVERY", "TICKET"];
  const saleWhere = { companyId, kind: { in: kinds }, status: { in: ["DELIVERED", "INVOICED"] as ("DELIVERED" | "INVOICED")[] }, date };
  const expenseWhere = { companyId, deletedAt: null, expenseDate: date };

  if (report === "fleet") {
    const vans = await prisma.store.findMany({ where: vanWhere, select: vanSelect, orderBy: [{ isActive: "desc" }, { name: "asc" }] });
    const locationId = { in: vans.map((van) => van.id) };
    const [sales, expenses] = await Promise.all([
      prisma.sale.groupBy({ by: ["locationId", "salesVanId"], where: { ...saleWhere, ...salesVanFilter(locationId.in) }, _sum: { total: true, paid: true }, _count: { _all: true } }),
      prisma.expense.groupBy({ by: ["locationId"], where: { ...expenseWhere, locationId }, _sum: { amount: true } }),
    ]);
    const salesByVan = new Map<string, { total: number; paid: number; sales: number }>();
    for (const row of sales) {
      const vanId = row.salesVanId ?? row.locationId;
      if (!vanId) continue;
      const totals = salesByVan.get(vanId) ?? { total: 0, paid: 0, sales: 0 };
      totals.total += Number(row._sum.total ?? 0);
      totals.paid += Number(row._sum.paid ?? 0);
      totals.sales += row._count._all;
      salesByVan.set(vanId, totals);
    }
    const expensesByVan = new Map(expenses.map((row) => [row.locationId, Number(row._sum.amount ?? 0)]));
    return NextResponse.json(vans.map((van) => {
      const row = salesByVan.get(van.id);
      return {
        ...van,
        total: row?.total ?? 0,
        paid: row?.paid ?? 0,
        sales: row?.sales ?? 0,
        expenses: expensesByVan.get(van.id) ?? 0,
      };
    }) satisfies FleetVan[]);
  }

  if (report === "van-detail") {
    const van = await prisma.store.findFirst({ where: { ...vanWhere, id: sp.get("van") ?? "" }, select: vanSelect });
    if (!van) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const locationId = van.id;
    const [sales, expenses, tournees] = await Promise.all([
      prisma.sale.findMany({
        where: { ...saleWhere, ...salesVanFilter([locationId]) },
        orderBy: [{ date: "desc" }, { id: "desc" }],
        select: {
          id: true, number: true, date: true, total: true, paid: true, clientId: true,
          client: { select: { name: true } },
          lines: {
            select: {
              productId: true, baseQty: true, lineTotal: true, unitCost: true,
              product: { select: { name: true, reference: true, baseUnitId: true, conversions: { select: { unitId: true, factor: true } } } },
            },
          },
        },
      }),
      prisma.expense.findMany({
        where: { ...expenseWhere, locationId },
        orderBy: [{ expenseDate: "desc" }, { id: "desc" }],
        select: { id: true, label: true, amount: true, expenseDate: true, type: { select: { name: true } } },
      }),
      prisma.tournee.findMany({
        where: { companyId, locationId, date },
        orderBy: [{ date: "desc" }, { slot: "asc" }],
        select: {
          id: true, date: true, status: true, autoClosed: true, startedAt: true, finishedAt: true,
          secteur: { select: { name: true } },
          stops: { select: { visited: true, sold: true, skipped: true } },
        },
      }),
    ]);
    const summary = aggregateVanReport({ sales, lines: sales.flatMap((sale) => sale.lines), expenses, tournees });
    const daily = new Map<string, { day: string; revenue: number; profit: number }>();
    const clients = new Map<string, { id: string; name: string; sales: number; total: number; paid: number; profit: number }>();
    const transactions = sales.map(({ lines, client, clientId, ...sale }) => {
      const total = Number(sale.total);
      const paid = Number(sale.paid);
      const profit = total - lines.reduce((cost, line) => cost + Number(line.baseQty) * Number(line.unitCost), 0);
      const day = reportDay.format(sale.date);
      const point = daily.get(day) ?? { day, revenue: 0, profit: 0 };
      point.revenue += total;
      point.profit += profit;
      daily.set(day, point);
      if (clientId && client) {
        const row = clients.get(clientId) ?? { id: clientId, name: client.name, sales: 0, total: 0, paid: 0, profit: 0 };
        row.sales += 1;
        row.total += total;
        row.paid += paid;
        row.profit += profit;
        clients.set(clientId, row);
      }
      return { ...sale, date: sale.date.toISOString(), total, paid, profit, client: client?.name ?? null };
    });
    return NextResponse.json({
      ...summary,
      van: { ...van, matricule: van.matricule ?? "" },
      trend: [...daily.values()].slice(0, 30).reverse(),
      clients: [...clients.values()].sort((a, b) => b.total - a.total),
      transactions,
      expenseRows: expenses.map(({ type, expenseDate, ...row }) => ({ ...row, date: expenseDate.toISOString(), amount: Number(row.amount), type: type?.name ?? null })),
      routes: tournees.map(({ stops, secteur, ...row }) => ({
        ...row,
        date: row.date.toISOString(),
        startedAt: row.startedAt?.toISOString() ?? null,
        finishedAt: row.finishedAt?.toISOString() ?? null,
        secteur: secteur?.name ?? null,
        planned: stops.length,
        visited: stops.filter((stop) => stop.visited).length,
        sold: stops.filter((stop) => stop.sold).length,
        skipped: stops.filter((stop) => stop.skipped).length,
      })),
    } satisfies VanDetail);
  }

  return NextResponse.json({ error: "bad_report" }, { status: 400 });
}
