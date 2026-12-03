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
