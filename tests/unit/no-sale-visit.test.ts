import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { settingsPatchSchema } from "@/lib/settings/validation";
import { syncOpSchema } from "@/lib/sync/validation";
import { openCustomerVisit } from "@/lib/livreur/use-customer-visits";
import { visitWithinRange } from "@/lib/livreur/visit-rules";
import { beginCustomerVisit, currentCustomerVisit, endCustomerVisit, recordVisitDocument } from "@/lib/livreur/visit-session";

vi.mock("@/lib/sync/client", () => ({
  goPage: (router: { push: (href: string) => void }, href: string) => router.push(href),
}));

const require = createRequire(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "distribuili-visit-"));
let prisma: typeof import("@/lib/db").prisma;
let visits: typeof import("@/lib/closed-visits/service");

beforeAll(async () => {
  const Database = require("libsql");
  const dbFile = join(root, "visits.db");
  const db = new Database(dbFile);
  db.exec(readFileSync(resolve(__dirname, "../../prisma/sqlite-init.sql"), "utf8"));
  db.close();
  process.env.DISTRIBUILI_DB = "local";
  process.env.DISTRIBUILI_SQLITE_URL = `file:${dbFile}`;
  process.env.DISTRIBUILI_SQLITE_CLIENT = resolve(__dirname, "../../src/generated/prisma-sqlite");
  ({ prisma } = await import("@/lib/db"));
  visits = await import("@/lib/closed-visits/service");
});

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(root, { recursive: true, force: true });
});

it("uses the 50 metre boundary and requires two valid locations", () => {
  const customer = { lat: 0, lng: 0 };
  const degreesForMetres = (meters: number) => meters / 6_371_000 * (180 / Math.PI);
  expect(visitWithinRange({ lat: degreesForMetres(49.999), lng: 0 }, customer)).toBe(true);
  expect(visitWithinRange({ lat: degreesForMetres(50.001), lng: 0 }, customer)).toBe(false);
  expect(visitWithinRange(null, customer)).toBe(false);
  expect(visitWithinRange(customer, { lat: 91, lng: 0 })).toBe(false);
});

it("normalizes the configured buttons and accepts the offline visit operation", () => {
  expect(settingsPatchSchema.parse({ noSaleVisitReasons: " No need \r\n\n Price \nNo need" }).noSaleVisitReasons).toBe("No need\nPrice");
  expect(settingsPatchSchema.safeParse({ noSaleVisitReasons: "x".repeat(101) }).success).toBe(false);
  expect(syncOpSchema.safeParse({ kind: "client-no-sale-visit", opId: "visit-op-1", payload: {} }).success).toBe(true);
});

it("tracks documents for the current customer visit only and resets on a new visit", () => {
  const session = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value),
    removeItem: (key: string) => session.delete(key),
  });
  try {
    const visit = { day: "2026-12-1", clientId: "customer", listHref: "/list", clientHref: "/customer" };
    const gpsPath = "/ar/livreur/2026-12-1/gps";
    vi.stubGlobal("window", { location: { pathname: gpsPath, search: "?filter=today" } });
    const push = vi.fn();
    openCustomerVisit({ push }, "ar", visit.day, "customer");
    expect(push).toHaveBeenCalledWith("/ar/livreur/2026-12-1/client/customer");
    expect(currentCustomerVisit(visit.day)?.listHref).toBe(gpsPath + "?filter=today");
    openCustomerVisit({ push }, "ar", visit.day, "customer", "commande");
    expect(push).toHaveBeenLastCalledWith("/ar/livreur/2026-12-1/commande?client=customer");
    expect(currentCustomerVisit(visit.day)?.clientHref).toBe(gpsPath + "?filter=today");
    openCustomerVisit({ push }, "ar", visit.day, "customer", "vente");
    expect(push).toHaveBeenLastCalledWith("/ar/livreur/2026-12-1/vente?client=customer");
    expect(currentCustomerVisit(visit.day)?.clientHref).toBe(gpsPath + "?filter=today");
    recordVisitDocument(visit.day, "other-customer");
    expect(currentCustomerVisit(visit.day, visit.clientId)?.hasDocument).toBe(false);
    recordVisitDocument(visit.day, visit.clientId);
    expect(currentCustomerVisit(visit.day, visit.clientId)?.hasDocument).toBe(true);
    beginCustomerVisit(visit);
    expect(currentCustomerVisit(visit.day)?.hasDocument).toBe(false);
    endCustomerVisit();
    expect(currentCustomerVisit(visit.day)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("records an eligible visit once, preserves its day, and rejects distance, removed reasons and existing documents", async () => {
  const { id: companyId } = await prisma.company.create({ data: { name: "Visit test" } });
  await prisma.companySettings.create({ data: { companyId, noSaleVisitReasons: "No need" } });
  const { id: userId } = await prisma.user.create({
    data: { companyId, username: "driver", fullName: "Driver", passwordHash: "x", role: "Vendeur" },
  });
  const { id: vanId } = await prisma.store.create({ data: { companyId, name: "Van", kind: "VAN", userId } });
  const { id: clientId } = await prisma.customer.create({
    data: { companyId, code: "CLT-1", name: "Shop", gpsLat: 36.7, gpsLng: 3.1 },
  });
  const occurredAt = new Date("2026-12-01T11:12:00Z");
  const startedAt = +occurredAt - 120_000;
  const tour = await prisma.tournee.create({ data: { companyId, locationId: vanId, date: occurredAt, startedAt: new Date(startedAt - 10_000) } });
  const stop = await prisma.tourneeStop.create({ data: { tourneeId: tour.id, clientId, position: 0 } });
  const input = { companyId, userId, vanId, clientId, opId: "visit-op-1", occurredAt, startedAt, lat: 36.7, lng: 3.1, reason: "No need" };
  await expect(visits.createNoSaleVisit({ ...input, lat: 36.701 })).rejects.toThrow("visit_out_of_range");
  await expect(visits.createNoSaleVisit({ ...input, reason: "Old reason" })).rejects.toThrow("bad_visit_reason");
  const id = await visits.createNoSaleVisit(input);
  expect(await visits.createNoSaleVisit(input)).toBe(id);
  expect(await visits.noSaleVisitIds(companyId, vanId, occurredAt)).toEqual([clientId]);
  expect(await visits.noSaleVisitIds(companyId, vanId, new Date("2026-12-01T23:00:00Z"))).toEqual([]);
  expect(await visits.closedClientIdsToday(companyId, vanId, occurredAt)).toEqual([]);
  expect(await prisma.tourneeStop.findUnique({ where: { id: stop.id } })).toMatchObject({ visited: true, sold: false });

  await prisma.sale.create({
    data: { companyId, clientId, createdById: userId, locationId: vanId, kind: "ORDER", channel: "VAN", number: "ORD-1", date: new Date(startedAt + 1000) },
  });
  await expect(visits.createNoSaleVisit({ ...input, opId: "visit-op-2" })).rejects.toThrow("visit_has_document");
});

it("requires every assigned client on the exact van tour, counting orders and typed reasons once", async () => {
  const { finishDay } = await import("@/lib/tournees/service");
  const { readTourProgress } = await import("@/lib/tournees/progress.server");
  const { tourProgressCounts } = await import("@/lib/tournees/progress");
  const company = await prisma.company.create({ data: { name: "Tour completion" } });
  const companyId = company.id;
  const user = await prisma.user.create({
    data: { companyId, username: "vendor", fullName: "Vendor", passwordHash: "x", role: "Vendeur" },
  });
  const van = await prisma.store.create({ data: { companyId, name: "Route van", kind: "VAN", userId: user.id, requireTourCompletion: true } });
  const otherVan = await prisma.store.create({ data: { companyId, name: "Other van", kind: "VAN" } });
  const [buyer, visitor, outsider] = await Promise.all(["Buy", "Visit", "Other"].map((name) =>
    prisma.customer.create({ data: { companyId, code: name, name, gpsLat: 36.7, gpsLng: 3.1 } }),
  ));
  const now = new Date();
  const startedAt = new Date(+now - 3000);
  const earlier = await prisma.tournee.create({ data: {
    companyId, locationId: van.id, date: now, startedAt: new Date(+now - 6000), finishedAt: new Date(+now - 4000),
    stops: { create: { clientId: visitor.id } },
  } });
  const tour = await prisma.tournee.create({ data: {
    companyId, locationId: van.id, date: now, startedAt, slot: 1,
    stops: { create: [{ clientId: buyer.id }, { clientId: visitor.id }] },
  } });
  const order = (clientId: string, tourneeId: string, locationId: string, number: string, date = now) => prisma.sale.create({
    data: { companyId, tourneeId, locationId, clientId, number, date, kind: "ORDER", channel: "VAN" },
  });
  await order(visitor.id, earlier.id, van.id, "EARLIER", new Date(+now - 5000));
  await order(outsider.id, tour.id, van.id, "UNASSIGNED");
  await order(visitor.id, tour.id, otherVan.id, "OTHER-VAN");
  await order(buyer.id, tour.id, van.id, "BUY-1");
  await order(buyer.id, tour.id, van.id, "BUY-2");
  await expect(finishDay(companyId, user.id, "Vendeur", tour.id, now)).rejects.toThrow("tour_incomplete");
  expect(tourProgressCounts(await readTourProgress(tour))).toMatchObject({ total: 2, visited: 1, remaining: 1 });

  const visitId = await visits.createNoSaleVisit({
    companyId, userId: user.id, vanId: van.id, clientId: visitor.id, opId: "typed-reason",
    note: "Client has enough stock", startedAt: +startedAt, occurredAt: now, lat: 36.7, lng: 3.1,
  });
  expect(await prisma.closedVisit.findUnique({ where: { id: visitId } })).toMatchObject({
    tourneeId: tour.id, noSaleReason: "Client has enough stock",
  });
  expect(await prisma.tourneeStop.findUnique({ where: { tourneeId_clientId: { tourneeId: earlier.id, clientId: visitor.id } } }))
    .toMatchObject({ visited: false });
  expect(tourProgressCounts(await readTourProgress(tour))).toEqual({ total: 2, visited: 2, withDocument: 1, withoutSale: 1, remaining: 0 });
  await expect(finishDay(companyId, user.id, "Vendeur", tour.id, now)).resolves.toMatchObject({ finishedAt: now });
});
