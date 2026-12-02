import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "gw-van-stats-"));
let prisma: typeof import("@/lib/db").prisma;
let loadStats: typeof import("@/lib/livreur/van-statistics").loadVanStatistics;

beforeAll(async () => {
  const Database = require("libsql");
  const file = join(root, "stats.db");
  const db = new Database(file);
  db.exec(readFileSync(resolve(__dirname, "../../prisma/sqlite-init.sql"), "utf8"));
  db.close();
  process.env.DISTRIBUILI_DB = "local";
  process.env.DISTRIBUILI_SQLITE_URL = `file:${file}`;
  process.env.DISTRIBUILI_SQLITE_CLIENT = resolve(__dirname, "../../src/generated/prisma-sqlite");
  ({ prisma } = await import("@/lib/db"));
  ({ loadVanStatistics: loadStats } = await import("@/lib/livreur/van-statistics"));
});

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(root, { recursive: true, force: true });
});

it("uses Algiers periods, actual van sales and the current tour's completed stops", async () => {
  const company = await prisma.company.create({ data: { name: "Stats QA" } });
  const companyId = company.id;
  const [van, other, unit, carton, client, second] = await Promise.all([
    prisma.store.create({ data: { companyId, name: "Van A", kind: "VAN" } }),
    prisma.store.create({ data: { companyId, name: "Van B", kind: "VAN" } }),
    prisma.unit.create({ data: { companyId, name: "Piece" } }),
    prisma.unit.create({ data: { companyId, name: "Carton" } }),
    prisma.customer.create({ data: { companyId, name: "One", code: "CL-1" } }),
    prisma.customer.create({ data: { companyId, name: "Two", code: "CL-2" } }),
  ]);
  const a = await prisma.product.create({ data: {
    companyId, name: "Wafers", baseUnitId: unit.id,
    conversions: { create: { unitId: carton.id, factor: 4 } },
  } });
  const b = await prisma.product.create({ data: { companyId, name: "Cookies", baseUnitId: unit.id } });
  const now = new Date("2026-12-08T11:00:00Z");
  const today = new Date("2026-12-08T08:00:00Z");
  const earlier = new Date("2026-12-05T08:00:00Z");
  const first = new Date("2026-12-01T08:00:00Z");
  const active = await prisma.tournee.create({
    data: { companyId, locationId: van.id, date: today, startedAt: today, slot: 1 },
  });
  const completed = await prisma.tournee.create({
    data: { companyId, locationId: van.id, date: today, startedAt: today, finishedAt: today, status: "CLOSED", slot: 0 },
  });
  await prisma.tourneeStop.createMany({ data: [
    { tourneeId: active.id, clientId: client.id, sold: true },
    { tourneeId: active.id, clientId: second.id, skipped: true },
    { tourneeId: completed.id, clientId: client.id, visited: true },
  ] });

  async function sale(number: string, date: Date, qty: number, overrides: { status?: "DRAFT" | "CANCELLED"; kind?: "ORDER" | "INVOICE" | "DELIVERY"; vanId?: string; productId?: string; bonus?: boolean } = {}) {
    await prisma.sale.create({
      data: {
        companyId, locationId: overrides.vanId ?? van.id, number, date, clientId: client.id,
        kind: overrides.kind ?? "TICKET", status: overrides.status ?? "DELIVERED", total: 100,
        lines: { create: { productId: overrides.productId ?? a.id, qty, baseQty: qty, unitPrice: 10, lineTotal: qty * 10, isBonus: overrides.bonus ?? false } },
      },
    });
  }
  await sale("day-a", new Date("2026-12-07T23:30:00Z"), 8);
  await sale("day-b", today, 12, { productId: b.id, kind: "DELIVERY" });
  await sale("week", earlier, 10);
  await sale("month", first, 15);
  await sale("bonus", today, 200, { productId: a.id, bonus: true });
  await sale("draft", today, 99, { status: "DRAFT" });
  await sale("cancelled", today, 99, { status: "CANCELLED" });
  await sale("order", today, 99, { kind: "ORDER" });
  await sale("invoice", today, 99, { kind: "INVOICE" });
  await sale("otherVan", today, 99, { vanId: other.id });
  await sale("prior-morning", new Date("2026-12-07T08:00:00Z"), 5);
  await sale("prior-afternoon", new Date("2026-12-07T15:00:00Z"), 3);

  const { periods } = await loadStats(companyId, van.id, now);
  expect(periods.day).toMatchObject({ from: "2026-12-08", planned: 2, visited: 1, sales: 3, salesTotal: 300 });
  expect(periods.day).toMatchObject({
    buyingCustomers: 1, averageSale: 100, previousTotal: 100, tickets: 2, deliveries: 1,
    outcomes: { sold: 1, visited: 0, skipped: 1, remaining: 0 },
  });
  expect(periods.day.orderStats).toMatchObject({ total: 1, value: 100, delivered: 1 });
  expect(periods.day.itinerary.map((stop) => [stop.name, stop.status])).toEqual([["One", "sold"], ["Two", "skipped"]]);
  expect(periods.day.trend.reduce((sum, bucket) => sum + bucket.total, 0)).toBe(300);
  expect(periods.day.trend.reduce((sum, bucket) => sum + bucket.previousTotal, 0)).toBe(100);
  expect(periods.day.products).toMatchObject([
    { id: b.id, name: "Cookies", unit: "Piece", qty: 12, displayQty: 12 },
    { id: a.id, name: "Wafers", unit: "Carton", qty: 8, displayQty: 2 },
  ]);
  expect(periods.week).toMatchObject({ from: "2026-12-05", planned: 3, visited: 2, sales: 6 });
  expect(periods.week.products[0]).toMatchObject({ id: a.id, qty: 26, displayQty: 6.5 });
  expect(periods.month).toMatchObject({ from: "2026-12-01", sales: 7 });
  expect(periods.month.products[0]).toMatchObject({ id: a.id, qty: 41 });
});

it("credits a delivered order to the selling van while counting dispatch on the fulfillment van", async () => {
  const { id: companyId } = await prisma.company.create({ data: { name: "Van attribution QA" } });
  const [seller, dispatcher] = await Promise.all(["Seller", "Dispatcher"].map((name) =>
    prisma.store.create({ data: { companyId, name, kind: "VAN" } }),
  ));
  const date = new Date("2026-12-08T09:00:00Z");
  const now = new Date("2026-12-08T11:00:00Z");
  const order = await prisma.sale.create({ data: {
    companyId, number: "CMD-X", kind: "ORDER", status: "DELIVERED", channel: "VAN", date,
    salesVanId: seller.id, locationId: dispatcher.id, total: 500,
  } });
  await prisma.sale.create({ data: {
    companyId, number: "BL-X", sourceId: order.id, kind: "DELIVERY", status: "INVOICED", channel: "VAN", date,
    salesVanId: seller.id, locationId: dispatcher.id, total: 500,
  } });
  const [selling, dispatching] = await Promise.all([loadStats(companyId, seller.id, now), loadStats(companyId, dispatcher.id, now)]);
  expect(selling.periods.day).toMatchObject({ sales: 1, deliveries: 0, salesTotal: 500, orderStats: { delivered: 1 } });
  expect(dispatching.periods.day).toMatchObject({ sales: 0, deliveries: 1, salesTotal: 0, orderStats: { delivered: 0 } });
});
