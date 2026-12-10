import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ getSession }));

const require = createRequire(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "gw-driver-debt-"));
let prisma: typeof import("@/lib/db").prisma;
let route: typeof import("@/app/api/livreur/debts/route");

beforeAll(async () => {
  const file = join(root, "debts.db");
  const Database = require("libsql");
  const db = new Database(file);
  db.exec(readFileSync(resolve(__dirname, "../../prisma/sqlite-init.sql"), "utf8"));
  db.close();
  process.env.DISTRIBUILI_DB = "local";
  process.env.DISTRIBUILI_SQLITE_URL = `file:${file}`;
  process.env.DISTRIBUILI_SQLITE_CLIENT = resolve(__dirname, "../../src/generated/prisma-sqlite");
  ({ prisma } = await import("@/lib/db"));
  route = await import("@/app/api/livreur/debts/route");
});

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(root, { recursive: true, force: true });
});

it("collects a scoped debt once, reconciles the oldest invoice, and keeps sale cash separate", async () => {
  const { id: companyId } = await prisma.company.create({ data: { name: "Driver collections" } });
  const { id: userId } = await prisma.user.create({ data: {
    companyId, username: "driver", fullName: "Driver", role: "Livreur", passwordHash: "test",
  } });
  const van = await prisma.store.create({ data: { companyId, kind: "VAN", name: "Van", userId } });
  const { code: wilayaCode } = await prisma.wilaya.create({ data: { code: 16, nameFr: "Alger", nameAr: "الجزائر" } });
  const sector = await prisma.secteur.create({ data: { companyId, wilayaCode, name: "Assigned" } });
  await prisma.tourneePlan.create({ data: {
    companyId, locationId: van.id, secteurId: sector.id, weekday: 1, anchorKey: "2026-11-30",
  } });
  const client = await prisma.customer.create({ data: { companyId, name: "Shop", code: "A", secteurId: sector.id, balance: 180 } });
  const outside = await prisma.customer.create({ data: { companyId, name: "Other shop", code: "B", balance: 200 } });
  const delivery = await prisma.sale.create({ data: {
    companyId, clientId: client.id, number: "BL-1", kind: "DELIVERY", status: "INVOICED",
    total: 100, paid: 0, date: new Date("2026-11-19T12:00:00Z"),
  } });
  await prisma.sale.createMany({ data: [
    { companyId, clientId: client.id, number: "FAC-1", kind: "INVOICE", status: "INVOICED", sourceId: delivery.id, total: 100, paid: 0, date: delivery.date },
    { companyId, clientId: client.id, number: "T-2", kind: "TICKET", status: "DELIVERED", total: 100, paid: 0, date: new Date("2026-11-20T12:00:00Z") },
  ] });
  const url = (id: string) => `http://localhost/api/livreur/debts?clientId=${id}&day=2026-12-03`;
  const post = (id: string, amount: number, opId: string) => route.POST(new Request(url(id), {
    method: "POST", body: JSON.stringify({ amount, opId }),
  }));
  getSession.mockResolvedValue({ companyId, userId, role: "Vendeur" });
  expect((await route.GET(new Request(url(client.id)))).status).toBe(403);
  getSession.mockResolvedValue({ companyId, userId, role: "Livreur" });
  expect((await route.GET(new Request(url(outside.id)))).status).toBe(404);
  expect((await post(outside.id, 10, "outside-scope")).status).toBe(404);
  const { GET: adminDebts } = await import("@/app/api/debts/clients/route");
  getSession.mockResolvedValue({ companyId, userId, role: "Admin" });
  const all = await adminDebts(new Request("http://localhost/api/debts/clients"));
  expect((await all.json()).rows.map((row: { code: string }) => row.code)).toEqual(["B", "A"]);
  const filtered = await adminDebts(new Request(`http://localhost/api/debts/clients?vanId=${van.id}&status=partial`));
  expect((await filtered.json()).rows.map((row: { code: string }) => row.code)).toEqual(["A"]);
  const missing = await adminDebts(new Request("http://localhost/api/debts/clients?vanId=unassigned"));
  expect(await missing.json()).toEqual({ rows: [] });
  getSession.mockResolvedValue({ companyId, userId, role: "Livreur" });
  const initial = await route.GET(new Request(url(client.id)));
  expect(await initial.json()).toMatchObject({ balance: 180, documents: [{ number: "FAC-1", due: 80 }, { number: "T-2", due: 100 }] });
  expect((await post(client.id, 181, "overpayment")).status).toBe(409);
  const payment = await post(client.id, 100, "collection-1");
  expect(payment.status).toBe(200);
  expect(await payment.json()).toMatchObject({ balance: 80, documents: [{ number: "FAC-1", due: 0 }, { number: "T-2", due: 80 }] });
  expect((await post(client.id, 100, "collection-1")).status).toBe(200);
  expect((await post(client.id, 80, "collection-2")).status).toBe(200);
  expect(await (await post(client.id, 80, "collection-2")).json()).toEqual({ balance: 0, documents: [] });
  const collected = await prisma.versement.findMany({ where: { companyId, clientId: client.id }, orderBy: { opId: "asc" } });
  expect(collected.map((row) => [row.kind, row.locationId, Number(row.amount)])).toEqual([
    ["CLIENT_PAYMENT", van.id, 100], ["CLIENT_PAYMENT", van.id, 80],
  ]);
  expect(Number((await prisma.sale.findUniqueOrThrow({ where: { id: delivery.id } })).paid)).toBe(0);
});

it("posts the unpaid amount on save and reduces it when the livreur records more cash", async () => {
  const { POST: sell } = await import("@/app/api/sales/tickets/route");
  const { GET: facture, POST: payFacture } = await import("@/app/api/sales/[id]/route");
  const { algiersDayKey } = await import("@/lib/tournees/days");
  const day = algiersDayKey(new Date());
  const { id: companyId } = await prisma.company.create({ data: { name: "Immediate sale debt" } });
  await prisma.companySettings.create({ data: { companyId, creditSalesEnabled: true } });
  const { id: userId } = await prisma.user.create({ data: {
    companyId, username: "driver", fullName: "Driver", role: "Livreur", passwordHash: "test",
  } });
  const { id: locationId } = await prisma.store.create({ data: { companyId, kind: "VAN", name: "Van", userId } });
  const wilaya = await prisma.wilaya.create({ data: { code: 31, nameFr: "Oran", nameAr: "وهران" } });
  const sector = await prisma.secteur.create({ data: { companyId, wilayaCode: wilaya.code, name: "Assigned" } });
  await prisma.tourneePlan.create({ data: { companyId, locationId, secteurId: sector.id, weekday: 1, anchorKey: day } });
  const { id: clientId } = await prisma.customer.create({ data: { companyId, name: "Shop", code: "A", secteurId: sector.id } });
  const { id: productId } = await prisma.product.create({ data: { companyId, name: "Wafers", salePrice: 100, stockQty: 2 } });
  await prisma.stockBatch.create({ data: { companyId, productId, storeId: locationId, qty: 2, initialQty: 2, unitCost: 60 } });
  getSession.mockResolvedValue({ companyId, userId, role: "Livreur" });

  const save = () => sell(new Request("http://localhost/api/sales/tickets", {
    method: "POST",
    headers: { "Idempotency-Key": "sale-credit-1" },
    body: JSON.stringify({ clientId, locationId, channel: "VAN", qrScanned: true, paid: 150, lines: [{ productId, qty: 2 }] }),
  }));
  const saved = await save();
  expect(saved.status).toBe(201);
  const ticket = await saved.json();
  expect(ticket).toMatchObject({ oldDebt: 0, newDebt: 50, sameDayPaymentPending: false });
  expect(await (await save()).json()).toMatchObject({ id: ticket.id, newDebt: 50 });
  expect(await prisma.adminNotification.findMany({ where: { companyId } })).toEqual([
    expect.objectContaining({ kind: "sale", details: expect.objectContaining({ actor: "Driver", client: "Shop", total: 200, paid: 150, due: 50 }) }),
  ]);

  const debtUrl = `http://localhost/api/livreur/debts?clientId=${clientId}&day=${day}`;
  const ticketUrl = `http://localhost/api/sales/${ticket.id}`;
  const params = { params: Promise.resolve({ id: ticket.id }) };
  expect(await (await route.GET(new Request(debtUrl))).json()).toMatchObject({ balance: 50, documents: [{ due: 50 }] });
  expect(await (await facture(new Request(ticketUrl), params)).json()).toMatchObject({ sameDayCollectible: 50 });
  const accountPayment = await route.POST(new Request(debtUrl, {
    method: "POST", body: JSON.stringify({ amount: 10, opId: "account-pay-1" }),
  }));
  expect(await accountPayment.json()).toMatchObject({ balance: 40 });
  expect(await prisma.adminNotification.findFirst({ where: { companyId, kind: "debtPaid" } })).toMatchObject({
    details: { actor: "Driver", client: "Shop", total: 10, balance: 40 },
  });

  const collect = (payment: number) => payFacture(new Request(ticketUrl, {
    method: "POST", body: JSON.stringify({ action: "collect-today", expectedPaid: 150, payment }),
  }), params);
  expect((await collect(50)).status).toBe(400);
  expect(await (await collect(15)).json()).toEqual({ paid: 165, remaining: 25 });
  expect(await (await collect(15)).json()).toEqual({ paid: 165, remaining: 25 });
  expect(await (await route.GET(new Request(debtUrl))).json()).toMatchObject({ balance: 25, documents: [{ due: 25 }] });
});

it("books a ticket pending under the old rule once even if it is still the sale day", async () => {
  const { postPendingTicketDebt } = await import("@/lib/sales/same-day-payment");
  const { id: companyId } = await prisma.company.create({ data: { name: "Pending sale debt" } });
  const { id: clientId } = await prisma.customer.create({ data: { companyId, name: "Shop", code: "A", balance: 25 } });
  const { id } = await prisma.sale.create({ data: {
    companyId, clientId, number: "TCK-1", kind: "TICKET", channel: "VAN", status: "DELIVERED",
    total: 100, paid: 40, sameDayPaymentPending: true,
  } });
  await postPendingTicketDebt(companyId);
  await postPendingTicketDebt(companyId);
  expect(Number((await prisma.customer.findUniqueOrThrow({ where: { id: clientId } })).balance)).toBe(85);
  expect((await prisma.sale.findUniqueOrThrow({ where: { id } })).sameDayPaymentPending).toBe(false);
});

it("keeps the notification inbox company-scoped and read state private to each admin", async () => {
  const { GET, POST } = await import("@/app/api/notifications/route");
  const inbox = () => GET(new Request("http://localhost/api/notifications"));
  const { notifyAdmin } = await import("@/lib/notifications/service");
  const company = await prisma.company.create({ data: { name: "Notification tenant" } });
  const other = await prisma.company.create({ data: { name: "Other tenant" } });
  const users = await Promise.all(["first", "second", "driver"].map((username) => prisma.user.create({
    data: { companyId: company.id, username, fullName: username, role: username === "driver" ? "Livreur" : "Admin", passwordHash: "test" },
  })));
  const record = (companyId: string, id: string) => prisma.$transaction((tx) =>
    notifyAdmin(tx, companyId, "visited", id, new Date(), "/tournees/test", { client: "Shop" }));
  await record(company.id, "stop-1");
  await record(company.id, "stop-1");
  await record(other.id, "other-stop");

  const actAs = (user: typeof users[number]) => getSession.mockResolvedValue({ companyId: company.id, userId: user.id, role: user.role });
  actAs(users[2]);
  expect((await inbox()).status).toBe(403);
  actAs(users[0]);
  expect(await (await inbox()).json()).toMatchObject({ unread: 1, rows: [{ key: "visited:stop-1", read: false }] });
  const mark = (key: string) => POST(new Request("http://localhost/api/notifications", { method: "POST", body: JSON.stringify({ key }) }));
  expect((await mark("visited:other-stop")).status).toBe(404);
  expect((await mark("visited:stop-1")).status).toBe(200);
  expect(await (await inbox()).json()).toMatchObject({ unread: 0, rows: [{ read: true }] });
  actAs(users[1]);
  expect(await (await inbox()).json()).toMatchObject({ unread: 1, rows: [{ read: false }] });

  const { POST: registerDevice } = await import("@/app/api/notifications/device/route");
  const device = (token: string) => registerDevice(new Request("http://localhost/api/notifications/device", {
    method: "POST", body: JSON.stringify({ token, locale: "fr" }),
  }));
  actAs(users[2]);
  expect((await device("driver-device-for-notifications")).status).toBe(403);
  actAs(users[0]);
  expect((await device("admin-device-for-notifications")).status).toBe(200);

  vi.stubEnv("FCM_PROJECT_ID", "golden-wafer-test");
  try {
    await record(company.id, "stop-2");
    await record(company.id, "stop-2");
    await record(other.id, "other-stop-2");
    expect(await prisma.adminPushDelivery.findMany({ where: { companyId: company.id } })).toEqual([
      expect.objectContaining({ token: "admin-device-for-notifications", key: "visited:stop-2" }),
    ]);
  } finally {
    vi.unstubAllEnvs();
  }
});
