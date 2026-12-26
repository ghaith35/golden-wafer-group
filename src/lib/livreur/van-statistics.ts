import { clientPaymentScope } from "@/lib/cash/collector";
import { salesVanFilter } from "@/lib/sales/attribution";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { colisOf } from "@/lib/threepack/match";
import { pickCurrentTour } from "@/lib/tournees/day-tours";
import { addDaysKey, algiersDayKey, algiersDayRange, weekStartKey } from "@/lib/tournees/days";

const periods = ["day", "week", "month"] as const;
export type VanStatisticsPeriod = (typeof periods)[number];
export type VanStopStatus = "sold" | "visited" | "skipped" | "remaining";

const hour = 3_600_000;
const dayLength = 24 * hour;
const bucketWidths = { day: 3 * hour, week: dayLength, month: 7 * dayLength };
const startOf = (key: string) => algiersDayRange(new Date(`${key}T12:00:00Z`)).gte.getTime();
const monthBefore = (key: string) => {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
};
const money = (total: number) => Math.round(total * 100) / 100;
const stopStatus = (stop: { visited: boolean; sold: boolean; skipped: boolean }): VanStopStatus =>
  stop.sold ? "sold" : stop.visited ? "visited" : stop.skipped ? "skipped" : "remaining";

export async function loadVanStatistics(companyId: string, vanId: string, now = new Date()) {
  const today = algiersDayKey(now);
  const starts = { day: today, week: weekStartKey(today), month: `${today.slice(0, 7)}-01` };
  const previous = { day: addDaysKey(today, -1), week: addDaysKey(starts.week, -7), month: monthBefore(starts.month) };
  const first = startOf(starts.week < starts.month ? starts.week : starts.month);
  const saleWindow = {
    companyId, ...salesVanFilter([vanId]),
    kind: { in: ["TICKET", "DELIVERY"] },
    status: { notIn: ["DRAFT", "CANCELLED"] },
  } satisfies Prisma.SaleWhereInput;
  const currentWindow = { gte: new Date(first), lte: now };
  const collections = await clientPaymentScope(prisma, companyId, vanId, now);
  const [tours, sales, orders, rankings, delivered, creditDocuments, debtPayments] = await Promise.all([
    prisma.tournee.findMany({
      where: { companyId, locationId: vanId, date: { gte: new Date(first), lt: algiersDayRange(now).lt } },
      select: {
        date: true, status: true, startedAt: true, finishedAt: true, slot: true, createdAt: true,
        secteur: { select: { name: true } },
        stops: {
          orderBy: { position: "asc" },
          select: { id: true, visited: true, sold: true, skipped: true, client: { select: { name: true } } },
        },
      },
    }),
    prisma.sale.findMany({
      where: {
        ...saleWindow,
        date: { gte: new Date(Math.min(...Object.values(previous).map(startOf))), lte: now },
      },
      orderBy: { date: "asc" },
      select: { date: true, clientId: true, total: true, kind: true, client: { select: { name: true } } },
    }),
    prisma.sale.findMany({
      where: { companyId, ...salesVanFilter([vanId]), kind: "ORDER", date: { gte: new Date(first), lte: now } },
      select: { date: true, status: true, total: true },
    }),
    Promise.all(periods.map((period) => prisma.saleLine.groupBy({
      by: ["productId"],
      where: {
        sale: { ...saleWindow, date: { gte: new Date(startOf(starts[period])), lte: now } },
        isBonus: false, baseQty: { gt: 0 },
      },
      _sum: { baseQty: true, lineTotal: true },
      orderBy: [{ _sum: { baseQty: "desc" } }, { productId: "asc" }],
      take: 10,
    }))),
    prisma.sale.findMany({
      where: { companyId, locationId: vanId, kind: "DELIVERY", status: { in: ["DELIVERED", "INVOICED"] }, date: { gte: new Date(first), lte: now } },
      select: { date: true },
    }),
    prisma.sale.findMany({
      where: {
        companyId, date: currentWindow, status: { in: ["DELIVERED", "INVOICED"] },
        sameDayPaymentPending: false,
        total: { gt: prisma.sale.fields.paid },
        client: { companyId, balance: { gt: 0 } },
        AND: [
          salesVanFilter([vanId]),
          { OR: [{ kind: { in: ["TICKET", "DELIVERY"] } }, { kind: "INVOICE", sourceId: null }] },
        ],
      },
      orderBy: [{ date: "desc" }, { id: "asc" }],
      select: {
        id: true, number: true, kind: true, date: true, total: true, paid: true,
        client: { select: { id: true, name: true, balance: true } },
        children: {
          where: { companyId, kind: "INVOICE", status: "INVOICED" },
          orderBy: [{ date: "desc" }, { id: "asc" }],
          take: 1,
          select: { number: true, kind: true, paid: true },
        },
      },
    }),
    prisma.versement.findMany({
      where: { companyId, ...collections, date: currentWindow },
      select: { date: true, amount: true },
    }),
  ]);
  const currentTour = pickCurrentTour(tours.filter((tour) => algiersDayKey(tour.date) === today));
  const openDocuments = creditDocuments.flatMap((sale) => {
    if (!sale.client) return [];
    // An invoice issued from a delivery copies its total and payment. Report the sale once.
    const invoice = sale.children[0];
    const due = money(Number(sale.total) - Math.max(Number(sale.paid), Number(invoice?.paid ?? 0)));
    if (due <= 0) return [];
    return [{
      id: sale.id, number: invoice?.number ?? sale.number, kind: invoice?.kind ?? sale.kind,
      date: sale.date.toISOString(), due, client: sale.client.name,
      clientId: sale.client.id, balance: Number(sale.client.balance),
    }];
  });

  const ids = [...new Set(rankings.flatMap((ranked) => ranked.map((row) => row.productId)))];
  const products = ids.length ? await prisma.product.findMany({
    where: { companyId, id: { in: ids } },
    select: {
      id: true, name: true, baseUnitId: true, baseUnit: { select: { name: true } },
      conversions: { select: { unitId: true, factor: true, unit: { select: { name: true } } } },
      images: { orderBy: { sortOrder: "asc" }, take: 1, select: { url: true } },
    },
  }) : [];
  const productsById = new Map(products.map((product) => {
    const colis = colisOf({
      baseUnitId: product.baseUnitId,
      conversions: product.conversions.map(({ unitId, factor }) => ({ unitId, factor: Number(factor) })),
    });
    const pack = product.conversions.find(({ unitId }) => unitId === colis?.unitId);
    return [product.id, {
      id: product.id,
      name: product.name,
      unit: pack?.unit.name ?? product.baseUnit?.name ?? null,
      factor: colis?.factor ?? 1,
      image: product.images[0]?.url ?? null,
    }];
  }));

  const data = periods.map((period, index) => {
    const from = starts[period];
    const start = startOf(from);
    const elapsed = Math.max(0, now.getTime() - start);
    const priorStart = startOf(previous[period]);
    const priorEnd = Math.min(start, priorStart + elapsed);
    const width = bucketWidths[period];
    const trend = Array.from({ length: Math.floor(elapsed / width) + 1 }, (_, i) => ({
      start: new Date(start + i * width).toISOString(),
      end: new Date(Math.min(now.getTime(), start + (i + 1) * width - 1)).toISOString(),
      total: 0, count: 0, previousTotal: 0, previousCount: 0,
    }));
    const buyers = new Map<string, { id: string; name: string; revenue: number }>();
    let salesCount = 0;
    let tickets = 0;
    let salesTotal = 0;
    let previousTotal = 0;
    for (const sale of sales) {
      const at = sale.date.getTime();
      const total = Number(sale.total);
      if (at >= start) {
        const bucket = trend[Math.floor((at - start) / width)];
        bucket.total += total;
        bucket.count += 1;
        salesCount += 1;
        tickets += Number(sale.kind === "TICKET");
        salesTotal += total;
        if (sale.clientId && sale.client) {
          const buyer = buyers.get(sale.clientId);
          if (buyer) buyer.revenue += total;
          else buyers.set(sale.clientId, { id: sale.clientId, name: sale.client.name, revenue: total });
        }
      } else if (at >= priorStart && at < priorEnd) {
        const bucket = trend[Math.floor((at - priorStart) / width)];
        bucket.previousTotal += total;
        bucket.previousCount += 1;
        previousTotal += total;
      }
    }

    const selectedTours = period === "day" ? (currentTour ? [currentTour] : []) : tours.filter((tour) => tour.date.getTime() >= start);
    const stops = selectedTours.flatMap((tour) => tour.stops);
    const outcomes = { sold: 0, visited: 0, skipped: 0, remaining: 0 };
    for (const stop of stops) outcomes[stopStatus(stop)] += 1;

    const ordersInPeriod = orders.filter((order) => order.date.getTime() >= start);
    const orderStats = { total: 0, value: 0, draft: 0, confirmed: 0, delivered: 0, cancelled: 0 };
    for (const order of ordersInPeriod) {
      orderStats.total += 1;
      if (order.status === "CANCELLED") orderStats.cancelled += 1;
      else {
        orderStats.value += Number(order.total);
        if (order.status === "DRAFT") orderStats.draft += 1;
        else if (order.status === "CONFIRMED") orderStats.confirmed += 1;
        else if (order.status === "DELIVERED" || order.status === "INVOICED") orderStats.delivered += 1;
      }
    }
    orderStats.value = money(orderStats.value);

    const debtDocuments = openDocuments.filter((document) => Date.parse(document.date) >= start);
    const debtorBalances = new Map(debtDocuments.map((document) => [document.clientId, document.balance]));
    const collected = debtPayments.reduce((total, payment) => payment.date.getTime() >= start ? total + Number(payment.amount) : total, 0);

    return {
      from,
      orderStats,
      debt: {
        documentDue: money(debtDocuments.reduce((total, document) => total + document.due, 0)),
        accountDue: money([...debtorBalances.values()].reduce((total, balance) => total + balance, 0)),
        customers: debtorBalances.size,
        collected: money(collected),
        documents: debtDocuments.map(({ id, number, kind, date, due, client }) => ({ id, number, kind, date, due, client })),
      },
      previousFrom: previous[period],
      previousTo: algiersDayKey(new Date(Math.max(priorStart, priorEnd - 1))),
      sales: salesCount,
      tickets,
      deliveries: delivered.filter((document) => document.date.getTime() >= start).length,
      salesTotal: money(salesTotal),
      buyingCustomers: buyers.size,
      topClients: [...buyers.values()]
        .map((buyer) => ({ ...buyer, revenue: money(buyer.revenue) }))
        .sort((a, b) => b.revenue - a.revenue || a.id.localeCompare(b.id))
        .slice(0, 10),
      averageSale: salesCount ? money(salesTotal / salesCount) : 0,
      previousTotal: money(previousTotal),
      trend: trend.map((bucket) => ({ ...bucket, total: money(bucket.total), previousTotal: money(bucket.previousTotal) })),
      visited: outcomes.sold + outcomes.visited,
      planned: stops.length,
      outcomes,
      tourCount: selectedTours.length,
      tourName: period === "day" ? currentTour?.secteur?.name ?? null : null,
      itinerary: period === "day" ? stops.map((stop) => ({ id: stop.id, name: stop.client.name, status: stopStatus(stop) })) : [],
      products: rankings[index].flatMap((row) => {
        const product = productsById.get(row.productId);
        const qty = Number(row._sum.baseQty ?? 0);
        return product ? [{
          id: product.id, name: product.name, unit: product.unit,
          image: product.image, qty, displayQty: qty / product.factor,
          lineTotal: Number(row._sum.lineTotal ?? 0),
        }] : [];
      }),
    };
  });
  return { today, generatedAt: now.toISOString(), periods: { day: data[0], week: data[1], month: data[2] } };
}

export type VanStatistics = Awaited<ReturnType<typeof loadVanStatistics>>;
export type VanStatisticsSummary = VanStatistics["periods"]["day"];
