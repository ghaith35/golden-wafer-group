import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ getSession }));
vi.mock("web-push", () => ({ sendNotification: vi.fn(async () => ({ statusCode: 201 })) }));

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
  const { saleOutstandingAmounts } = await import("@/lib/sales/collections");
  const invoice = await prisma.sale.findFirstOrThrow({ where: { companyId, number: "FAC-1" } });
  const laterTicket = await prisma.sale.findFirstOrThrow({ where: { companyId, number: "T-2" } });
  // The earlier delivery absorbs the legacy credit even when it is outside the selected range.
  expect(await saleOutstandingAmounts(prisma, companyId, [laterTicket])).toEqual(new Map([[laterTicket.id, 100]]));
  expect(await saleOutstandingAmounts(prisma, companyId, [delivery, invoice])).toEqual(new Map([[delivery.id, 80], [invoice.id, 80]]));
  expect((await post(client.id, 181, "overpayment")).status).toBe(409);
  const payment = await post(client.id, 100, "collection-1");
  expect(payment.status).toBe(200);
  expect(await payment.json()).toMatchObject({ balance: 80, documents: [{ number: "FAC-1", due: 0 }, { number: "T-2", due: 80 }] });
  expect(await saleOutstandingAmounts(prisma, companyId, [delivery, invoice, laterTicket])).toEqual(new Map([[delivery.id, 0], [invoice.id, 0], [laterTicket.id, 80]]));
  expect((await post(client.id, 100, "collection-1")).status).toBe(200);
  expect((await post(client.id, 80, "collection-2")).status).toBe(200);
  expect(await (await post(client.id, 80, "collection-2")).json()).toEqual({ balance: 0, documents: [] });
  const collected = await prisma.versement.findMany({ where: { companyId, clientId: client.id }, orderBy: { opId: "asc" } });
  expect(collected.map((row) => row.collectorId)).toEqual([userId, userId]);
  expect(collected.map((row) => [row.kind, row.locationId, Number(row.amount)])).toEqual([
    ["CLIENT_PAYMENT", van.id, 100], ["CLIENT_PAYMENT", van.id, 80],
  ]);
  expect(Number((await prisma.sale.findUniqueOrThrow({ where: { id: delivery.id } })).paid)).toBe(0);
  expect(await saleOutstandingAmounts(prisma, companyId, [delivery, invoice, laterTicket])).toEqual(new Map([[delivery.id, 0], [invoice.id, 0], [laterTicket.id, 0]]));
  const settled = await adminDebts(new Request("http://localhost/api/debts/clients?search=Shop&status=settled"));
  expect((await settled.json()).rows).toMatchObject([{ id: client.id, balance: 0, openDocs: 0, status: "settled" }]);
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
    expect.objectContaining({ kind: "saleWithDebt", details: expect.objectContaining({ actor: "Driver", client: "Shop", total: 200, paid: 150, due: 50 }) }),
  ]);

  const debtUrl = `http://localhost/api/livreur/debts?clientId=${clientId}&day=${day}`;
  const ticketUrl = `http://localhost/api/sales/${ticket.id}`;
  const params = { params: Promise.resolve({ id: ticket.id }) };
  expect(await (await route.GET(new Request(debtUrl))).json()).toMatchObject({ balance: 50, documents: [{ due: 50 }] });
  expect(await (await facture(new Request(ticketUrl), params)).json()).toMatchObject({ sameDayCollectible: 50, outstanding: 50 });
  const accountPayment = await route.POST(new Request(debtUrl, {
    method: "POST", body: JSON.stringify({ amount: 10, opId: "account-pay-1" }),
  }));
  expect(await accountPayment.json()).toMatchObject({ balance: 40 });
  expect(await (await facture(new Request(ticketUrl), params)).json()).toMatchObject({ sameDayCollectible: 40, outstanding: 40 });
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
  expect(await (await facture(new Request(ticketUrl), params)).json()).toMatchObject({ sameDayCollectible: 25, outstanding: 25 });

  const { handleSync } = await import("@/lib/sync/engine");
  const deviceToken = "driver-debt-sync-test";
  await prisma.device.create({ data: {
    companyId, userId, locationId, label: "Phone",
    tokenHash: createHash("sha256").update(deviceToken).digest("hex"),
  } });
  const syncPayment = (opId: string, amount: number) => handleSync({
    deviceToken, pull: false,
    ops: [{ kind: "versement", opId, payload: { kind: "CLIENT_PAYMENT", clientId, amount } }],
  });
  expect((await syncPayment("offline-overpayment", 26)).applied).toMatchObject([
    { ok: false, error: "overpayment", permanent: true },
  ]);
  const applied = (await syncPayment("offline-clear-debt", 25)).applied;
  expect(applied).toMatchObject([{ ok: true }]);
  expect((await syncPayment("offline-clear-debt", 25)).applied).toEqual(applied);
  expect((await syncPayment("offline-duplicate-collection", 25)).applied).toMatchObject([
    { ok: false, error: "overpayment", permanent: true },
  ]);
  expect(Number((await prisma.customer.findUniqueOrThrow({ where: { id: clientId } })).balance)).toBe(0);
  expect(await (await facture(new Request(ticketUrl), params)).json()).toMatchObject({ sameDayCollectible: 0, outstanding: 0 });
  const payments = await prisma.versement.findMany({ where: { companyId, clientId }, orderBy: { opId: "asc" } });
  expect(payments.map(({ opId }) => opId)).toEqual(["account-pay-1", "offline-clear-debt"]);
  const allocations = await prisma.clientPaymentAllocation.findMany({ where: { saleId: ticket.id } });
  expect(allocations.map(({ amount }) => Number(amount)).sort((a, b) => a - b)).toEqual([10, 25]);
  const { updateTicket, cancelSale } = await import("@/lib/sales/service");
  await expect(updateTicket(companyId, ticket.id, {
    clientId, locationId, channel: "VAN", paid: 200, lines: [{ productId, qty: 2 }],
  })).rejects.toMatchObject({ message: "debt_payment_allocated" });
  await expect(cancelSale(companyId, ticket.id)).rejects.toMatchObject({ message: "debt_payment_allocated" });
  expect(await prisma.sale.findUniqueOrThrow({ where: { id: ticket.id } })).toMatchObject({ status: "DELIVERED" });

  const cash = await import("@/app/api/versements/route");
  const newCash = await cash.POST(new Request("http://localhost/api/versements", {
    method: "POST",
    body: JSON.stringify({ kind: "CLIENT_PAYMENT", clientId, amount: 25 }),
  }));
  expect(newCash.status).toBe(409);
  expect(Number((await prisma.customer.findUniqueOrThrow({ where: { id: clientId } })).balance)).toBe(0);
});

it("credits the collecting driver once despite a stale phone, original sale van and delayed sync", async () => {
  const { handleSync } = await import("@/lib/sync/engine");
  const { vanDayCash } = await import("@/lib/cash/daily");
  const { algiersDayKey } = await import("@/lib/tournees/days");
  const { startDay } = await import("@/lib/tournees/service");
  const { id: companyId } = await prisma.company.create({ data: { name: "Driver swap" } });
  const [collector, seller] = await Promise.all(["V03", "V02"].map((username) => prisma.user.create({
    data: { companyId, username, fullName: username, role: "Livreur", passwordHash: "test" },
  })));
  const old = await prisma.store.create({ data: { companyId, name: "BOXER3 2014", kind: "VAN", userId: seller.id } });
  const current = await prisma.store.create({ data: { companyId, name: "BOXER3 2013", kind: "VAN", userId: collector.id } });
  const customer = await prisma.customer.create({ data: { companyId, name: "Shop", code: "C", balance: 22000 } });
  await prisma.sale.create({ data: {
    companyId, clientId: customer.id, number: "TCK-0523", kind: "TICKET", status: "DELIVERED",
    locationId: old.id, createdById: seller.id, total: 22000, paid: 0, date: new Date(Date.now() - 7 * 86400000),
  } });
  const deviceToken = "stale-van-collection";
  await prisma.device.create({ data: {
    companyId, userId: collector.id, locationId: old.id, label: "Old pairing",
    tokenHash: createHash("sha256").update(deviceToken).digest("hex"),
  } });
  const now = new Date();
  const day = new Date(algiersDayKey(now) + "T00:00:00Z");
  const tour = await prisma.tournee.create({ data: { companyId, date: day, locationId: current.id } });
  await startDay(companyId, collector.id, "Livreur", tour.id, now);
  const sync = () => handleSync({
    deviceToken, pull: false, locationId: old.id, ops: [{
      kind: "versement", opId: "swapped-van-collection", occurredAt: now.getTime(),
      payload: { kind: "CLIENT_PAYMENT", clientId: customer.id, amount: 22000, locationId: old.id, collectorId: collector.id },
    }],
  });
  const mismatch = await handleSync({
    deviceToken, pull: false, ops: [{
      kind: "versement", opId: "different-collector", payload: {
        kind: "CLIENT_PAYMENT", clientId: customer.id, amount: 22000, collectorId: seller.id,
      },
    }],
  });
  expect(mismatch.applied).toMatchObject([{ ok: false, error: "collector_mismatch" }]);
  expect((await sync()).applied).toMatchObject([{ ok: true }]);
  expect((await sync()).applied).toMatchObject([{ ok: true }]);
  const where = { companyId, clientId: customer.id };
  expect(await prisma.versement.findMany({ where })).toEqual([
    expect.objectContaining({ collectorId: collector.id, locationId: current.id, tourneeId: tour.id }),
  ]);
  const dayLocal = new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  const collected = async (id: string) => (await vanDayCash(companyId, id, dayLocal)).clientPayments;
  expect(await collected(old.id)).toBe(0);
  expect(await collected(current.id)).toBe(22000);
  expect(Number((await prisma.customer.findUniqueOrThrow({ where: { id: customer.id } })).balance)).toBe(0);
  await prisma.store.update({ where: { id: current.id }, data: { userId: null } });
  await prisma.store.update({ where: { id: old.id }, data: { userId: collector.id } });
  expect(await collected(current.id)).toBe(0);
  expect(await collected(old.id)).toBe(22000);
  expect((await sync()).applied).toMatchObject([{ ok: true }]);
  expect(await prisma.versement.count({ where })).toBe(1);

  // Yesterday's offline payment arrives after the driver has switched vans.
  const yesterday = new Date(now.getTime() - 86400000);
  const previousTour = await prisma.tournee.create({ data: {
    companyId, date: new Date(algiersDayKey(yesterday) + "T00:00:00Z"), locationId: current.id,
    startedById: collector.id, startedAt: yesterday, finishedAt: yesterday, status: "CLOSED",
  } });
  const other = await prisma.customer.create({ data: { companyId, name: "Second shop", code: "D", balance: 500 } });
  const delayed = await handleSync({
    deviceToken, pull: false, ops: [{
      kind: "versement", opId: "previous-shift-payment", occurredAt: yesterday.getTime(),
      payload: { kind: "CLIENT_PAYMENT", clientId: other.id, amount: 500 },
    }],
  });
  expect(delayed.applied).toMatchObject([{ ok: true }]);
  expect(await prisma.versement.findFirstOrThrow({ where: { companyId, clientId: other.id } })).toMatchObject({
    collectorId: collector.id, locationId: current.id, tourneeId: previousTour.id,
  });
  const previousDay = new Date(dayLocal);
  previousDay.setDate(previousDay.getDate() - 1);
  expect((await vanDayCash(companyId, current.id, previousDay)).clientPayments).toBe(500);
  expect((await vanDayCash(companyId, old.id, previousDay)).clientPayments).toBe(0);
});

it("reconciles sales outstanding amounts with the customer ledger after collections", async () => {
  const { saleOutstandingAmounts } = await import("@/lib/sales/collections");
  const { GET: adminDebts, POST: collect } = await import("@/app/api/debts/clients/route");
  const { id: companyId } = await prisma.company.create({ data: { name: "Sales collections" } });
  getSession.mockResolvedValue({ companyId, role: "Admin" });
  const cases = [
    { total: 22081, balance: 22000 },
    { total: 4450, balance: 0 },
    { total: 5290, balance: 0 },
    { total: 13360, balance: 0 },
    { total: 1680, balance: 0 },
    { total: 41921, balance: 6921 },
    { total: 10560, balance: 0 },
  ];
  for (const [index, { total, balance }] of cases.entries()) {
    // Include both legacy collections without allocations and newly allocated payments.
    const initialBalance = balance > 0 ? total : balance;
    const client = await prisma.customer.create({ data: { companyId, name: `Shop ${index}`, code: `C${index}`, balance: initialBalance } });
    await prisma.sale.create({ data: {
      companyId, clientId: client.id, number: `TCK-${index}`, kind: "TICKET", status: "DELIVERED",
      date: new Date("2026-12-12T10:00:00Z"), total, paid: 0,
    } });
    if (balance > 0) {
      const payment = await collect(new Request("http://localhost/api/debts/clients", {
        method: "POST", body: JSON.stringify({ clientId: client.id, amount: total - balance }),
      }));
      expect(payment.status).toBe(201);
    }
  }
  const sales = await prisma.sale.findMany({ where: { companyId } });
  expect(sales.reduce((sum, sale) => sum + Number(sale.total) - Number(sale.paid), 0)).toBe(99342);
  const outstanding = await saleOutstandingAmounts(prisma, companyId, sales);
  expect([...outstanding.values()].reduce((sum, due) => sum + due, 0)).toBe(28921);
  const { rows } = await (await adminDebts(new Request("http://localhost/api/debts/clients"))).json();
  expect(rows.reduce((sum: number, row: { balance: number }) => sum + row.balance, 0)).toBe(28921);
  expect([...outstanding.values()].filter((due) => due > 0).sort((a, b) => a - b)).toEqual([6921, 22000]);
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

it("enrolls an admin PWA, queues one Web Push delivery, and removes it with the subscription", async () => {
  const { GET, POST, PATCH, DELETE } = await import("@/app/api/notifications/web/route");
  const { notifyAdmin } = await import("@/lib/notifications/service");
  const { dispatchAdminPush } = await import("@/lib/notifications/push-worker");
  const { sendNotification } = await import("web-push");
  const { id: companyId } = await prisma.company.create({ data: { name: "PWA tenant" } });
  const { id: userId } = await prisma.user.create({ data: {
    companyId, username: "pwa-admin", fullName: "PWA Admin", role: "Admin", passwordHash: "test",
  } });
  const endpoint = "https://web.push.apple.com/example-subscription";
  const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16, 2).toString("base64url") };
  const request = (method: string, fields: object) => new Request("http://localhost/api/notifications/web", {
    method, body: JSON.stringify(fields),
  });
  vi.stubEnv("WEB_PUSH_PUBLIC_KEY", "test-public");
  vi.stubEnv("WEB_PUSH_PRIVATE_KEY", "test-private");
  vi.stubEnv("WEB_PUSH_SUBJECT", "https://golden-wafer-group.khiatadz.com");
  try {
    getSession.mockResolvedValue({ companyId, userId, role: "Livreur" });
    expect((await POST(request("POST", { locale: "fr", endpoint, keys }))).status).toBe(403);
    getSession.mockResolvedValue({ companyId, userId, role: "Admin" });
    expect(await (await GET()).json()).toEqual({ enabled: true, publicKey: "test-public" });
    expect((await POST(request("POST", { locale: "fr", endpoint: "https://127.0.0.1/private", keys }))).status).toBe(400);
    expect((await POST(request("POST", { locale: "fr", endpoint, keys }))).status).toBe(200);
    expect(await (await PATCH(request("PATCH", { endpoint }))).json()).toEqual({ registered: true });

    const add = () => prisma.$transaction((tx) => notifyAdmin(tx, companyId, "visited", "pwa-test", new Date(), "/tournees/test", { actor: "Ahmed", client: "Shop", day: "2026-12-10", sector: "Centre" }));
    await add();
    await add();
    expect(await prisma.adminPushDelivery.findMany({ where: { companyId } })).toEqual([
      expect.objectContaining({ token: endpoint, key: "visited:pwa-test" }),
    ]);
    expect(await dispatchAdminPush(undefined)).toEqual({ sent: 1, failed: 0 });
    expect(sendNotification).toHaveBeenCalledWith({ endpoint, keys }, JSON.stringify({
      key: "visited:pwa-test", body: "Ahmed a marqué Shop comme visité sur la tournée du 2026-12-10 dans Centre.", locale: "fr",
    }), expect.objectContaining({ TTL: 3600 }));
    expect(await dispatchAdminPush(undefined)).toEqual({ sent: 0, failed: 0 });
    expect((await POST(request("POST", { locale: "ar", endpoint, keys }))).status).toBe(200);
    await prisma.$transaction((tx) => notifyAdmin(tx, companyId, "sale", "sale-preview", new Date(), "/sales/test", {
      actor: "أحمد", client: "متجر الاختبار", day: "2026-12-10", sector: "الوسط", total: 12500.5, paid: 10000, due: 2500.5,
    }));
    expect(await dispatchAdminPush(undefined)).toEqual({ sent: 1, failed: 0 });
    const preview = JSON.parse(vi.mocked(sendNotification).mock.calls.at(-1)?.[1] as string);
    expect(preview.body).toContain("باع أحمد للزبون متجر الاختبار");
    expect(preview.body).toMatch(/12\s*500\.50? DA/);
    expect(preview.body).toMatch(/2\s*500\.50? DA/);

    expect((await DELETE(request("DELETE", { endpoint }))).status).toBe(200);
    expect(await (await PATCH(request("PATCH", { endpoint }))).json()).toEqual({ registered: false });
    expect(await prisma.adminPushDelivery.count({ where: { companyId } })).toBe(0);
  } finally {
    vi.unstubAllEnvs();
  }
});
