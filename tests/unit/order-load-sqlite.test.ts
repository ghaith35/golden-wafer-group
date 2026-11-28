import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "distribuili-order-load-"));
let prisma: typeof import("@/lib/db").prisma;
let load: typeof import("@/lib/sales/order-load");
let sales: typeof import("@/lib/sales/service");
let vanHolds: typeof import("@/lib/holds").vanHolds;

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
  const { id: clientId } = await prisma.customer.create({ data: { companyId, code: "CLT-1", name: "Shop" } });
  const { id: vanId } = await prisma.store.create({ data: { companyId, name: "Van", kind: "VAN", qrSellRequired: false } });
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
  return { companyId, userId, clientId, vanId, depotId, productId, order, stock };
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
    expect(transfers[0].lines.map((line) => Number(line.confirmedQty))).toEqual([2]);
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ held: 14, free: 0 });
    await expect(load.confirmAndLoadOrder(companyId, userId, draft.id, vanId, { [productId]: 8 })).rejects.toThrow("bad_status");
    expect(await prisma.transfer.count({ where: { companyId } })).toBe(1);
  });

  it("protects reserved units from ordinary van sales and releases them on cancellation or delivery", async () => {
    const { companyId, userId, vanId, depotId, productId, order, stock } = await fixture(10, 1);
    const first = await order(4);
    const second = await order(4);
    for (const sale of [first, second]) {
      await load.confirmAndLoadOrder(companyId, userId, sale.id, vanId, { [productId]: 4 });
    }
    await expect(sales.createTicket(companyId, userId, {
      locationId: vanId, channel: "VAN", lines: [{ productId, qty: 3 }],
    })).rejects.toThrow("insufficient_stock");
    expect(await stock(vanId)).toBe(10);
    await sales.deliverOrder(companyId, first.id, vanId, 4);
    expect(await stock(vanId)).toBe(6);
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ held: 4, free: 2 });
    await sales.cancelSale(companyId, second.id);
    expect((await vanHolds(companyId, vanId)).holds[0]).toMatchObject({ held: 0, free: 6 });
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
