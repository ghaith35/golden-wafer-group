import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { declareTransfer } from "@/lib/inventory/service";
import { heldVanLines, lockStockProducts } from "@/lib/inventory/stock";

type Db = Prisma.TransactionClient;

export type OrderLoadRow = {
  productId: string;
  name: string;
  baseUnit: string;
  needed: number;
  vanStock: number;
  held: number;
  free: number;
  depotStock: number;
  packFactor: number | null;
};

const qty = (value: number) => Math.round(value * 1000) / 1000;

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

async function loadOrder(db: Db, companyId: string, saleId: string, vanId: string) {
  const order = await db.sale.findFirst({
    where: { id: saleId, companyId, kind: "ORDER" },
    select: {
      id: true, number: true, status: true, updatedAt: true,
      lines: { select: {
        productId: true, baseQty: true,
        product: { select: {
          name: true, baseUnit: { select: { name: true } },
          conversions: { where: { factor: { gt: 1 } }, orderBy: { factor: "asc" }, take: 1, select: { factor: true } },
        } },
      } },
    },
  });
  if (!order) fail("not_found", 404);
  if (order.status !== "DRAFT") fail("bad_status", 409);
  if (!order.lines.length) fail("empty_order");
  const van = await db.store.findFirst({
    where: { id: vanId, companyId, kind: "VAN", isActive: true },
    select: { id: true, user: { select: { role: true } } },
  });
  if (!van) fail("bad_van");
  if (van.user?.role === "Vendeur") fail("vendeur_no_stock");
  const depot = await db.store.findFirst({
    where: { companyId, kind: "DEPOT", isActive: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const settings = await db.companySettings.findUnique({ where: { companyId }, select: { pieceSalesEnabled: true } });
  return { order, van, depot, packOnly: settings?.pieceSalesEnabled === false };
}

async function buildPreview(db: Db, companyId: string, { order, van, depot, packOnly }: Awaited<ReturnType<typeof loadOrder>>) {
  const needs = new Map<string, OrderLoadRow>();
  for (const line of order.lines) {
    const entry = needs.get(line.productId) ?? {
      productId: line.productId, name: line.product.name, baseUnit: line.product.baseUnit?.name ?? "",
      needed: 0, vanStock: 0, held: 0, free: 0, depotStock: 0,
      packFactor: packOnly && line.product.conversions.length ? Number(line.product.conversions[0].factor) : null,
    };
    entry.needed = qty(entry.needed + Number(line.baseQty));
    needs.set(line.productId, entry);
  }
  const ids = [...needs.keys()];
  const vanStock = await db.stockBatch.groupBy({
    by: ["productId"], where: { companyId, storeId: van.id, transferId: null, productId: { in: ids } }, _sum: { qty: true },
  });
  const holds = await db.saleLine.groupBy({
    by: ["productId"], where: { ...heldVanLines(companyId, van.id, order.id), productId: { in: ids } }, _sum: { baseQty: true },
  });
  const depotStock = depot ? await db.stockBatch.groupBy({
    by: ["productId"],
    where: { companyId, storeId: depot.id, transferId: null, productId: { in: ids }, qty: { gt: 0 } },
    _sum: { qty: true },
  }) : [];
  const vanQty = new Map(vanStock.map((row) => [row.productId, Number(row._sum.qty ?? 0)]));
  const heldQty = new Map(holds.map((row) => [row.productId, Number(row._sum.baseQty ?? 0)]));
  const depotQty = new Map(depotStock.map((row) => [row.productId, Number(row._sum.qty ?? 0)]));
  return [...needs.values()].map((row) => {
    const vanStock = qty(vanQty.get(row.productId) ?? 0);
    const held = qty(heldQty.get(row.productId) ?? 0);
    return { ...row, vanStock, held, free: Math.max(0, qty(vanStock - held)), depotStock: qty(depotQty.get(row.productId) ?? 0) };
  });
}

export async function previewOrderLoad(companyId: string, saleId: string, vanId: string) {
  const load = await loadOrder(prisma, companyId, saleId, vanId);
  return { rows: await buildPreview(prisma, companyId, load), orderVersion: load.order.updatedAt.toISOString() };
}

export function lockOrderForStatus(db: Db, companyId: string, saleId: string, status: "DRAFT" | "CONFIRMED") {
  return db.$executeRaw`
    UPDATE "sales" SET "status" = "status"
    WHERE "id" = ${saleId} AND "companyId" = ${companyId}
      AND "kind" = 'ORDER' AND CAST("status" AS TEXT) = ${status}
  `;
}

export async function confirmAndLoadOrder(
  companyId: string,
  userId: string,
  saleId: string,
  vanId: string,
  fromVan: Record<string, number> = {},
  orderVersion?: string,
) {
  return prisma.$transaction(async (tx) => {
    // Claim the draft before reading its lines. A second confirmation cannot
    // transfer the same order, and all changes roll back on a stock shortage.
    if (!await lockOrderForStatus(tx, companyId, saleId, "DRAFT")) {
      const order = await tx.sale.findFirst({ where: { id: saleId, companyId, kind: "ORDER" }, select: { status: true } });
      if (!order) fail("not_found", 404);
      fail("bad_status", 409);
    }
    const load = await loadOrder(tx, companyId, saleId, vanId);
    if (orderVersion && load.order.updatedAt.toISOString() !== orderVersion) fail("order_changed", 409);
    await lockStockProducts(tx, companyId, load.order.lines.map((line) => line.productId));
    const rows = await buildPreview(tx, companyId, load);
    const ids = new Set(rows.map((row) => row.productId));
    if (Object.keys(fromVan).some((id) => !ids.has(id))) fail("validation_error");

    const transferLines = [];
    for (const row of rows) {
      const selected = Object.hasOwn(fromVan, row.productId) ? fromVan[row.productId] : 0;
      if (!Number.isFinite(selected) || selected < 0 || Math.abs(qty(selected) - selected) > 1e-9 || selected > row.needed) fail("validation_error");
      const remaining = qty(row.needed - selected);
      if (selected > row.free || (row.held > 0 && row.vanStock < row.held)) {
        fail(`van_stock_changed: ${row.name}`, 409);
      }
      if (remaining > row.depotStock) fail(`insufficient_stock: ${row.name} (${row.depotStock}/${remaining})`);
      if (remaining > 0) transferLines.push({ productId: row.productId, qty: remaining });
    }
    if (transferLines.length) {
      if (!load.depot) fail("no_depot");
      const transfer = await declareTransfer(companyId, userId, {
        fromLocationId: load.depot.id, toLocationId: load.van.id,
        notes: `Commande ${load.order.number}`, lines: transferLines,
      }, { tx });
      if (transfer.status !== "CONFIRMED") fail("bad_status");
    }
    return tx.sale.update({
      where: { id: saleId },
      data: { status: "CONFIRMED", channel: "VAN", locationId: load.van.id },
      include: { client: true, location: true, lines: { include: { product: true } } },
    });
  });
}
