import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ getSession }));

const require = createRequire(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "distribuili-order-load-"));
let prisma: typeof import("@/lib/db").prisma;
let load: typeof import("@/lib/sales/order-load");
let sales: typeof import("@/lib/sales/service");
let vanHolds: typeof import("@/lib/holds").vanHolds;
let route: typeof import("@/app/api/sales/[id]/route");

beforeAll(async () => {
  const Database = require("libsql");
  const dbFile = join(root, "orders.db");
  const db = new Database(dbFile);
  db.exec(readFileSync(resolve(__dirname, "../../prisma/sqlite-init.sql"), "utf8"));
  db.close();
  process.env.DISTRIBUILI_DB = "local";
  process.env.DISTRIBUILI_SQLITE_URL = `file:${dbFile}`;
  process.env.DISTRIBUILI_SQLITE_CLIENT = resolve(__dirname, "../../src/generated/prisma-sqlite");
  ({ prisma } = await import("@/lib/db"));
  load = await import("@/lib/sales/order-load");
  sales = await import("@/lib/sales/service");
  ({ vanHolds } = await import("@/lib/holds"));
  route = await import("@/app/api/sales/[id]/route");
});

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(root, { recursive: true, force: true });
});

async function fixture(vanQty: number, depotQty: number) {
  const { id: companyId } = await prisma.company.create({ data: { name: "Reservation shop" } });
  await prisma.companySettings.create({
    data: { companyId, oversellAllowed: true, pieceSalesEnabled: true },
  });
  const { id: userId } = await prisma.user.create({
    data: { companyId, username: "admin", fullName: "Admin", passwordHash: "x", role: "Admin" },
  });
  const { id: driverId } = await prisma.user.create({
    data: { companyId, username: "driver", fullName: "Driver", passwordHash: "x", role: "Livreur" },
  });
  const { id: clientId } = await prisma.customer.create({ data: { companyId, code: "CLT-1", name: "Shop" } });
  const { id: vanId } = await prisma.store.create({ data: { companyId, name: "Van", kind: "VAN", userId: driverId, qrSellRequired: false } });
  const { id: depotId } = await prisma.store.create({ data: { companyId, name: "Depot", kind: "DEPOT" } });
  const { id: productId } = await prisma.product.create({
    data: { companyId, name: "Wafers", stockQty: vanQty + depotQty, salePrice: 1 },
  });
  for (const [storeId, qty] of [[vanId, vanQty], [depotId, depotQty]] as const) {
    if (qty > 0) await prisma.stockBatch.create({ data: { companyId, productId, storeId, qty, initialQty: qty, unitCost: 0.5 } });
  }
  const order = (...quantities: number[]) => sales.createOrder(companyId, {
    clientId, locationId: vanId, channel: "VAN", lines: quantities.map((qty) => ({ productId, qty })),
  });
  const stock = async (storeId: string) => Number((await prisma.stockBatch.aggregate({
    where: { companyId, storeId, productId, transferId: null }, _sum: { qty: true },
  }))._sum.qty ?? 0);
  return { companyId, userId, driverId, clientId, vanId, depotId, productId, order, stock };
}

describe("Van stock reservation when accepting an order", () => {
  it("combines order lines and transfers only the depot remainder", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(12, 20);
    const prior = await order(4);
    await load.confirmAndLoadOrder(companyId, userId, prior.id, vanId, { [productId]: 4 });
    const draft = await order(6, 4);
    const { rows: [preview], orderVersion } = await load.previewOrderLoad(companyId, draft.id, vanId);
    expect(preview).toMatchObject({ needed: 10, held: 4, free: 8, depotStock: 20 });
    await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 8 }, orderVersion);

    expect(await stock(depotId)).toBe(18);
    expect(await stock(vanId)).toBe(14);
    const transfers = await prisma.transfer.findMany({ where: { companyId }, include: { lines: true } });
    expect(transfers).toHaveLength(1);
    expect(transfers[0].status).toBe("CONFIRMED");
    expect(transfers[0].sourceOrderId).toBe(draft.id);
    expect(transfers[0].lines.map((line) => Number(line.confirmedQty))).toEqual([2]);
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ held: 14, free: 0 });
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 8 })).rejects.toThrow("bad_status");
    expect(await prisma.transfer.count({ where: { companyId } })).toBe(1);
  });

  it("preserves the pre-vendor through reassignment, delivery and invoicing", async () => {
    const { companyId, userId, driverId, vanId, clientId, productId, stock } = await fixture(8, 0);
    const seller = await prisma.user.create({
      data: { companyId, username: "seller", fullName: "Seller", passwordHash: "x", role: "Vendeur" },
    });
    const sellingVan = await prisma.store.create({
      data: { companyId, name: "Selling van", kind: "VAN", userId: seller.id },
    });
    const order = await sales.createOrder(companyId, {
      clientId, locationId: sellingVan.id, channel: "VAN", lines: [{ productId, qty: 4 }],
    }, { createdBy: seller.id });
    await load.confirmAndLoadOrder(companyId, userId, order.id, vanId, { [productId]: 4 });
    const delivery = await sales.deliverOrder(companyId, order.id, vanId, 4, { staffUserId: driverId });
    const invoice = await sales.createInvoice(companyId, delivery.id);
    for (const document of [delivery, invoice]) {
      expect(document).toMatchObject({
        createdById: seller.id, deliveredById: driverId, salesVanId: sellingVan.id, locationId: vanId,
      });
    }
    expect(await stock(vanId)).toBe(4);
    expect(await stock(sellingVan.id)).toBe(0);
  });

  it("sells reserved stock, fulfills a physically available order and rejects a short delivery", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(10, 1);
    const first = await order(4);
    const second = await order(4);
    for (const sale of [first, second]) {
      await load.confirmAndLoadOrder(companyId, userId, sale.id, vanId, { [productId]: 4 });
    }
    await prisma.companySettings.update({ where: { companyId }, data: { oversellAllowed: false } });
    await sales.createTicket(companyId, userId, {
      locationId: vanId, channel: "VAN", lines: [{ productId, qty: 3 }],
    });
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ vanStock: 7, held: 8, free: -1 });
    await expect(sales.createTicket(companyId, userId, {
      locationId: vanId, channel: "VAN", lines: [{ productId, qty: 8 }],
    })).rejects.toThrow("insufficient_stock");
    await sales.deliverOrder(companyId, first.id, vanId, 4);
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ vanStock: 3, held: 4, free: -1 });
    await prisma.companySettings.update({ where: { companyId }, data: { oversellAllowed: true } });
    await expect(sales.deliverOrder(companyId, second.id, vanId, 4)).rejects.toThrow("insufficient_stock");
    expect(await prisma.sale.findUnique({ where: { id: second.id } })).toMatchObject({ status: "CONFIRMED" });
    expect(await stock(vanId)).toBe(3);
    await sales.cancelSale(companyId, second.id);
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ held: 0, free: 3 });
    expect(await stock(depotId)).toBe(1);
    expect(await prisma.transfer.count({ where: { companyId } })).toBe(0);
  });

  it("keeps the order in draft and leaves both stocks intact when the chosen split is stale or short", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(2, 2);
    const draft = await order(5);
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 3 })).rejects.toThrow("van_stock_changed");
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 2 })).rejects.toThrow("insufficient_stock");
    expect(await prisma.sale.findUnique({ where: { id: draft.id } })).toMatchObject({ status: "DRAFT" });
    expect(await stock(vanId)).toBe(2);
    expect(await stock(depotId)).toBe(2);
    expect(await prisma.transfer.count({ where: { companyId } })).toBe(0);
  });

  it("rejects a preview after the draft changes", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(5, 5);
    const draft = await order(5);
    const { orderVersion } = await load.previewOrderLoad(companyId, draft.id, vanId);
    await prisma.sale.update({ where: { id: draft.id }, data: { notes: "Changed", updatedAt: new Date(Date.parse(orderVersion) + 1000) } });
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 4 }, orderVersion))
      .rejects.toThrow("order_changed");
    expect(await stock(depotId)).toBe(5);
    expect(await prisma.sale.findUnique({ where: { id: draft.id } })).toMatchObject({ status: "DRAFT" });
  });

  it("preserves whole-pack rules for the depot transfer and rolls back invalid splits", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(7, 10);
    const draft = await order(10);
    const { id: unitId } = await prisma.unit.create({ data: { companyId, name: "Carton" } });
    await prisma.productUnitConversion.create({ data: { productId, unitId, factor: 5 } });
    await prisma.companySettings.update({ where: { companyId }, data: { pieceSalesEnabled: false } });
    const { rows: [preview] } = await load.previewOrderLoad(companyId, draft.id, vanId);
    expect(preview.packFactor).toBe(5);
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 7 }))
      .rejects.toThrow("pack_only_qty");
    expect(await prisma.sale.findUnique({ where: { id: draft.id } })).toMatchObject({ status: "DRAFT" });
    expect(await stock(vanId)).toBe(7);
    expect(await stock(depotId)).toBe(10);
    await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 5 });
    expect(await stock(vanId)).toBe(12);
    expect(await stock(depotId)).toBe(5);
  });
});

describe("Reactivate a cancelled order", () => {
  it("reuses stock already loaded on the same van and rejects a stale cancellation", async () => {
    const { companyId, userId, driverId, vanId, depotId, productId, order, stock } = await fixture(2, 10);
    const draft = await order(6);
    const confirmed = await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 2 });
    const orderVersion = confirmed.updatedAt.toISOString();
    await sales.cancelSale(companyId, draft.id, { staffUserId: driverId, orderVersion });
    await sales.cancelSale(companyId, draft.id, { staffUserId: driverId, orderVersion });
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ vanStock: 6, held: 0, free: 6 });
    expect(await stock(depotId)).toBe(6);

    const preview = await load.previewOrderLoad(companyId, draft.id, vanId, "CANCELLED");
    expect(preview.rows[0]).toMatchObject({ needed: 6, vanStock: 6, held: 0, free: 6 });
    await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 6 }, preview.orderVersion, "CANCELLED");
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, {}, preview.orderVersion, "CANCELLED")).rejects.toThrow("bad_status");
    await expect(sales.cancelSale(companyId, draft.id, { staffUserId: driverId, orderVersion })).rejects.toThrow("order_changed");
    await expect(sales.deliverOrder(companyId, draft.id, vanId, 6, { staffUserId: driverId, orderVersion })).rejects.toThrow("order_changed");
    expect(await prisma.transfer.count({ where: { companyId } })).toBe(1);
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ vanStock: 6, held: 6, free: 0 });
    expect(await stock(depotId)).toBe(6);
  });

  it("lets only the admin reactivate on a different van and delivers from that van exactly once", async () => {
    const { companyId, userId, driverId, clientId, vanId, depotId, productId, order, stock } = await fixture(8, 5);
    const receiver = await prisma.user.create({ data: { companyId, username: "receiver", fullName: "Receiver", passwordHash: "x", role: "Livreur" } });
    const { id: newVan } = await prisma.store.create({ data: { companyId, name: "Second van", kind: "VAN", userId: receiver.id } });
    const tournee = await prisma.tournee.create({ data: { companyId, locationId: vanId, date: new Date() } });
    await prisma.stockBatch.create({ data: { companyId, productId, storeId: newVan, qty: 4, initialQty: 4, unitCost: 0.5 } });
    await prisma.product.update({ where: { id: productId }, data: { stockQty: { increment: 4 } } });
    const other = await sales.createOrder(companyId, { clientId, locationId: newVan, lines: [{ productId, qty: 3 }] });
    await load.confirmAndLoadOrder(companyId, userId, other.id, newVan, { [productId]: 3 });
    const draft = await order(2, 4);
    await prisma.sale.update({ where: { id: draft.id }, data: { tourneeId: tournee.id } });
    await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 6 });

    const ctx = { params: Promise.resolve({ id: draft.id }) };
    const url = `http://localhost/api/sales/${draft.id}`;
    const post = (body: Record<string, unknown>) => route.POST(new Request(url, { method: "POST", body: JSON.stringify(body) }), ctx);
    getSession.mockReturnValue({ companyId, userId: driverId, role: "Livreur" });
    expect((await post({ action: "cancel" })).status).toBe(200);
    const previewUrl = `${url}?loadFor=${newVan}&reactivate=1`;
    expect((await route.GET(new Request(previewUrl), ctx)).status).toBe(403);
    expect((await post({ action: "reactivate-order", locationId: newVan })).status).toBe(403);

    getSession.mockReturnValue({ companyId, userId, role: "Admin" });
    const preview = await (await route.GET(new Request(previewUrl), ctx)).json();
    expect(preview.rows[0]).toMatchObject({ needed: 6, vanStock: 4, held: 3, free: 1, depotStock: 5 });
    const reactivate = { action: "reactivate-order", locationId: newVan, orderVersion: preview.orderVersion };
    expect((await post({ ...reactivate, fromVan: { [productId]: 2 } })).status).toBe(409);
    expect((await post({ ...reactivate, fromVan: { [productId]: 0 } })).status).toBe(400);
    expect(await stock(depotId)).toBe(5);
    expect(await stock(newVan)).toBe(4);
    expect(await prisma.sale.findUnique({ where: { id: draft.id } })).toMatchObject({ status: "CANCELLED", locationId: vanId });
    expect((await post({ ...reactivate, fromVan: { [productId]: 1 } })).status).toBe(200);
    expect(await prisma.sale.findUnique({ where: { id: draft.id } })).toMatchObject({ status: "CONFIRMED", locationId: newVan, tourneeId: null });
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ vanStock: 8, held: 0, free: 8 });
    expect((await vanHolds(companyId, newVan)).holds[0]).toMatchObject({ vanStock: 9, held: 9, free: 0 });
    expect(await stock(depotId)).toBe(0);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stockQty)).toBe(17);

    const delivery = { action: "deliver", locationId: newVan, paid: 6 };
    expect((await post({ ...delivery, locationId: vanId })).status).toBe(409);
    getSession.mockReturnValue({ companyId, userId: driverId, role: "Livreur" });
    expect((await post({ action: "cancel" })).status).toBe(403);
    expect((await post(delivery)).status).toBe(403);
    getSession.mockReturnValue({ companyId, userId: receiver.id, role: "Livreur" });
    expect((await post(delivery)).status).toBe(200);
    expect((await post(delivery)).status).toBe(400);
    expect(await stock(vanId)).toBe(8);
    expect((await vanHolds(companyId, newVan)).holds[0]).toMatchObject({ vanStock: 3, held: 3, free: 0 });
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stockQty)).toBe(11);
  });

  it("blocks reactivation for a legacy cancelled order with an active delivery", async () => {
    const { companyId, userId, vanId, productId, order, stock } = await fixture(8, 4);
    const draft = await order(4);
    await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 4 });
    await sales.deliverOrder(companyId, draft.id, vanId, 4);
    await expect(sales.cancelSale(companyId, draft.id)).rejects.toThrow("bad_status");
    await prisma.sale.update({ where: { id: draft.id }, data: { status: "CANCELLED" } });
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 4 }, undefined, "CANCELLED"))
      .rejects.toThrow("order_has_delivery");
    expect(await stock(vanId)).toBe(4);
  });

  it("can reactivate a reopened order without allowing its original delivery to consume stock again", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(8, 4);
    const draft = await order(4);
    await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 4 });
    const originalDelivery = await sales.deliverOrder(companyId, draft.id, vanId, 4);
    await sales.reopenOrder(companyId, draft.id);
    await sales.cancelSale(companyId, draft.id);
    await load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 4 }, undefined, "CANCELLED");
    await expect(sales.uncancelDelivery(companyId, originalDelivery.id)).rejects.toThrow("bad_status");
    await sales.deliverOrder(companyId, draft.id, vanId);
    await expect(sales.uncancelDelivery(companyId, originalDelivery.id)).rejects.toThrow("order_has_delivery");
    expect(await stock(vanId)).toBe(4);
    expect(await stock(depotId)).toBe(4);
  });
});

describe("Order draft amendments", () => {
  function orderApi(id: string) {
    const url = `http://localhost/api/sales/${id}`;
    const ctx = { params: Promise.resolve({ id }) };
    return {
      get: async () => (await route.GET(new Request(url), ctx)).json(),
      post: (body: Record<string, unknown>, opId?: string) => route.POST(new Request(url, {
        method: "POST", body: JSON.stringify(body), headers: opId ? { "Idempotency-Key": opId } : undefined,
      }), ctx),
    };
  }

  it.each(["Livreur", "Vendeur"] as const)("lets a %s edit repeatedly and delete their own untouched order", async (role) => {
    const { companyId, driverId, vanId, clientId, productId } = await fixture(5, 5);
    await prisma.user.update({ where: { id: driverId }, data: { role } });
    const draft = await sales.createOrder(companyId, { clientId, locationId: vanId, lines: [{ productId, qty: 1 }] }, { createdBy: driverId });
    const api = orderApi(draft.id);
    getSession.mockReturnValue({ companyId, userId: driverId, role });
    expect(await api.get()).toMatchObject({ canEditDraft: true });
    const edit = {
      action: "edit-draft", orderVersion: draft.updatedAt.toISOString(), clientId: "ignored",
      paid: 42, notes: "Changed", lines: [{ productId, qty: 2, unitPrice: 42 }],
    };
    expect((await api.post(edit, "staff-edit-first")).status).toBe(200);
    const edited = await api.get();
    expect((await api.post(edit, "staff-edit-first")).status).toBe(200);
    expect(await api.get()).toMatchObject({ updatedAt: edited.updatedAt, canEditDraft: true, clientId, number: draft.number, paid: "0", total: "2", notes: "Changed" });
    const remove = { action: "delete-draft", orderVersion: edit.orderVersion };
    expect((await api.post(remove, "staff-delete-stale")).status).toBe(409);
    expect((await api.post({ ...edit, orderVersion: edited.updatedAt, lines: [{ productId, qty: 3 }] }, "staff-edit-second")).status).toBe(200);
    const latest = await api.get();
    expect(latest).toMatchObject({ canEditDraft: true, total: "3" });
    expect((await api.post({ ...remove, orderVersion: latest.updatedAt }, "staff-delete-current")).status).toBe(200);
    expect((await api.post({ ...remove, orderVersion: latest.updatedAt }, "staff-delete-current")).status).toBe(200);
    expect(await prisma.sale.count({ where: { id: draft.id } })).toBe(0);
    expect(await prisma.saleLine.count({ where: { saleId: draft.id } })).toBe(0);
  });

  it("locks an order once the office edits, assigns, or confirms it and rejects mutations from another driver", async () => {
    const { companyId, userId, driverId, vanId, clientId, productId } = await fixture(10, 10);
    const input = { clientId, locationId: vanId, lines: [{ productId, qty: 1 }] };
    for (const action of ["update-order", "assign", "confirm"]) {
      const draft = await sales.createOrder(companyId, input, { createdBy: driverId });
      const api = orderApi(draft.id);
      getSession.mockReturnValue({ companyId, userId: "another-driver", role: "Livreur" });
      expect(await api.get()).toMatchObject({ canEditDraft: false });
      expect((await api.post({ action: "delete-draft", orderVersion: draft.updatedAt.toISOString() }, "wrong-creator")).status).toBe(403);
      getSession.mockReturnValue({ companyId, userId, role: "Admin" });
      expect((await api.post({ action, ...input, notes: "Office" })).status).toBe(200);
      getSession.mockReturnValue({ companyId, userId: driverId, role: "Vendeur" });
      const locked = await api.get();
      expect(locked.canEditDraft).toBe(false);
      const orderVersion = locked.updatedAt;
      expect((await api.post({ action: "edit-draft", orderVersion, lines: input.lines }, "locked-edit")).status).toBe(409);
      expect((await api.post({ action: "delete-draft", orderVersion }, "locked-delete")).status).toBe(409);
    }
  });

  it("replays queued changes exactly once and rejects an offline delete after an office edit", async () => {
    const { companyId, driverId, vanId, clientId, productId } = await fixture(10, 10);
    const input = { clientId, locationId: vanId, lines: [{ productId, qty: 1 }] };
    const deviceToken = "order-draft-test-device";
    await prisma.device.create({
      data: { companyId, userId: driverId, locationId: vanId, label: "Phone", tokenHash: createHash("sha256").update(deviceToken).digest("hex") },
    });
    const { handleSync } = await import("@/lib/sync/engine");
    const sync = (ops: NonNullable<Parameters<typeof handleSync>[0]["ops"]>) => handleSync({ deviceToken, ops, pull: false });
    const blocked = await sales.createOrder(companyId, input, { createdBy: driverId });
    await sales.updateOrder(companyId, blocked.id, { ...input, notes: "Office" });
    const remove = {
      opId: "offline-delete-blocked", kind: "order-draft-delete" as const,
      payload: { saleId: blocked.id, orderVersion: blocked.updatedAt.toISOString() },
    };
    expect((await sync([remove])).applied).toMatchObject([{ ok: false, permanent: true, error: "order_draft_locked" }]);
    expect(await prisma.sale.findUnique({ where: { id: blocked.id } })).toMatchObject({ notes: "Office" });

    const createOpId = "offline-create-before-amendment";
    const created = await sales.createOrder(companyId, input, { createdBy: driverId, opId: createOpId });
    const edit = {
      opId: "offline-edit-unsynced-id", kind: "order-draft-update" as const,
      payload: { saleId: `pending:${createOpId}`, orderVersion: null, notes: "Phone", lines: [{ productId, qty: 4 }] },
    };
    expect((await sync([edit])).applied).toMatchObject([{ ok: true, id: created.id }]);
    expect((await sync([edit])).applied).toMatchObject([{ ok: true, id: created.id }]);
    const result = await prisma.sale.findUniqueOrThrow({ where: { id: created.id }, include: { lines: true } });
    expect(result.notes).toBe("Phone");
    expect(result.lines.map((line) => Number(line.qty))).toEqual([4]);
  });
});

describe("Order confirmation groups", () => {
  async function groupRequest(body: object) {
    const api = await import("@/app/api/sales/order-groups/route");
    return api.POST(new Request("http://localhost/api/sales/order-groups", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
  }

  it("reviews base-unit quantities, then saves one company-scoped group across retries", async () => {
    const { companyId, userId, clientId, vanId, productId, order, stock } = await fixture(15, 10);
    const baseUnit = await prisma.unit.create({ data: { companyId, name: "Piece" } });
    const carton = await prisma.unit.create({ data: { companyId, name: "Carton" } });
    await prisma.product.update({ where: { id: productId }, data: { baseUnitId: baseUnit.id } });
    await prisma.productUnitConversion.create({ data: { productId, unitId: carton.id, factor: 5 } });
    const first = await sales.createOrder(companyId, {
      clientId, locationId: vanId, channel: "VAN", lines: [{ productId, unitId: carton.id, qty: 2 }],
    });
    const second = await order(2, 1);
    getSession.mockResolvedValue({ companyId, userId, role: "Admin" });
    const preview = await groupRequest({ action: "preview", ids: [first.id, second.id] });
    expect(preview.status).toBe(200);
    const { id, summary } = await preview.json() as {
      id: string; summary: import("@/lib/sales/order-groups").OrderGroupSummary;
    };
    expect(summary.products).toEqual([{ id: productId, name: "Wafers", reference: null, unit: "Piece", quantity: 13, pack: { name: "Carton", factor: 5 } }]);
    expect(summary.orders.find((entry) => entry.id === second.id)?.items).toEqual([{ productId, quantity: 3 }]);
    expect(await prisma.sale.count({ where: { companyId, status: "DRAFT" } })).toBe(2);

    const confirmation = { action: "confirm", id, versions: Object.fromEntries(summary.orders.map((entry) => [entry.id, entry.version])) };
    expect((await groupRequest(confirmation)).status).toBe(200);
    expect((await groupRequest(confirmation)).status).toBe(200);
    expect(await prisma.sale.count({ where: { companyId, status: "CONFIRMED" } })).toBe(2);
    expect(await stock(vanId)).toBe(15);

    const { GET } = await import("@/app/api/sales/order-groups/route");
    const history = new Request("http://localhost/api/sales/order-groups");
    expect(await (await GET(history)).json()).toMatchObject({ groups: [{ id, summary }], next: null });
    const other = await fixture(0, 0);
    getSession.mockResolvedValue({ companyId: other.companyId, userId: other.userId, role: "Admin" });
    expect(await (await GET(history)).json()).toEqual({ groups: [], next: null });
    expect((await groupRequest({ action: "preview", ids: [first.id] })).status).toBe(409);
  });

  it("reserves free van stock and transfers only the group remainder, even on retry", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(5, 10);
    const destination = await prisma.store.create({ data: { companyId, name: "Chosen van", kind: "VAN" } });
    await prisma.stockBatch.create({ data: { companyId, productId, storeId: destination.id, qty: 4, initialQty: 4, unitCost: 0.5 } });
    await prisma.product.update({ where: { id: productId }, data: { stockQty: { increment: 4 } } });
    const orders = [await order(2), await order(3)];
    getSession.mockResolvedValue({ companyId, userId, role: "Admin" });
    const review = await groupRequest({ action: "preview", ids: orders.map(({ id }) => id) });
    expect(review.status).toBe(200);
    const { id, summary } = await review.json() as { id: string; summary: import("@/lib/sales/order-groups").OrderGroupSummary };
    const versions = Object.fromEntries(summary.orders.map((entry) => [entry.id, entry.version]));
    const loadPreview = await groupRequest({ action: "load-preview", vanId: destination.id, versions });
    expect(loadPreview.status).toBe(200);
    expect(await loadPreview.json()).toMatchObject({ rows: [{ productId, needed: 5, free: 4, depotStock: 10 }] });
    const body = { action: "confirm", id, vanId: destination.id, versions, fromVan: { [productId]: 4 } };
    expect((await groupRequest({ ...body, fromVan: { [productId]: 5 } })).status).toBe(409);
    expect(await stock(depotId)).toBe(10);
    const confirmed = await groupRequest(body);
    expect(confirmed.status).toBe(200);
    const { summary: savedSummary } = await confirmed.json();
    expect(savedSummary.orders).toMatchObject(orders.map(() => ({ locationId: destination.id, location: "Chosen van" })));
    expect(savedSummary.depotLoad).toEqual({ vanName: "Chosen van", products: [{ productId, quantity: 1 }] });
    expect((await groupRequest(body)).status).toBe(200);
    expect(await prisma.transfer.count({ where: { companyId, status: "CONFIRMED" } })).toBe(1);
    expect(await stock(depotId)).toBe(9);
    expect(await stock(destination.id)).toBe(5);
    expect(await stock(vanId)).toBe(5);
  });

  it("leaves every order in draft when combined van demand is short or the preview is stale", async () => {
    const { companyId, userId, order } = await fixture(5, 10);
    const first = await order(3);
    const second = await order(3);
    getSession.mockResolvedValue({ companyId, userId, role: "Admin" });
    const preview = await groupRequest({ action: "preview", ids: [first.id, second.id] });
    expect(preview.status).toBe(200);
    const { id, summary } = await preview.json() as {
      id: string; summary: import("@/lib/sales/order-groups").OrderGroupSummary;
    };
    const request = { action: "confirm", id, versions: Object.fromEntries(summary.orders.map((entry) => [entry.id, entry.version])) };
    const short = await groupRequest(request);
    expect(await short.json()).toMatchObject({ error: "insufficient_stock" });
    expect(short.status).toBe(400);
    await prisma.sale.update({ where: { id: first.id }, data: { updatedAt: new Date(+first.updatedAt + 1000) } });
    const stale = await groupRequest(request);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "order_changed" });
    expect(await prisma.sale.count({ where: { companyId, status: "DRAFT" } })).toBe(2);
    expect(await prisma.orderConfirmationGroup.count({ where: { companyId } })).toBe(0);
  });
});
