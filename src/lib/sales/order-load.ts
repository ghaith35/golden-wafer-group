import type { Prisma, SaleStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { declareTransfer } from "@/lib/inventory/service";
import { vanStockAvailability, lockStockProducts } from "@/lib/inventory/stock";

type Db = Prisma.TransactionClient;
type LoadStatus = "DRAFT" | "CANCELLED";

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
  pack?: { name: string; factor: number };
};

const qty = (value: number) => Math.round(value * 1000) / 1000;

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

async function loadOrder(db: Db, companyId: string, saleId: string, vanId: string, status: LoadStatus) {
  const order = await db.sale.findFirst({
    where: { id: saleId, companyId, kind: "ORDER" },
    select: {
      id: true, number: true, status: true, updatedAt: true,
      tournee: { select: { locationId: true } },
      children: {
        where: { OR: [{ status: { not: "CANCELLED" } }, { children: { some: { status: { not: "CANCELLED" } } } }] },
        select: { id: true }, take: 1,
      },
      lines: { select: {
        productId: true, baseQty: true,
        product: { select: {
          name: true, baseUnit: { select: { name: true } },
          conversions: { where: { factor: { gt: 1 } }, orderBy: { factor: "asc" }, take: 1, select: { factor: true, unit: { select: { name: true } } } },
        } },
      } },
    },
  });
  if (!order) fail("not_found", 404);
  if (order.status !== status) fail("bad_status", 409);
  if (order.children.length) fail("order_has_delivery", 409);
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
    const pack = line.product.conversions[0];
    const entry = needs.get(line.productId) ?? {
      productId: line.productId, name: line.product.name, baseUnit: line.product.baseUnit?.name ?? "",
      needed: 0, vanStock: 0, held: 0, free: 0, depotStock: 0,
      packFactor: packOnly && pack ? Number(pack.factor) : null,
      ...(pack ? { pack: { name: pack.unit.name, factor: Number(pack.factor) } } : {}),
    };
    entry.needed = qty(entry.needed + Number(line.baseQty));
    needs.set(line.productId, entry);
  }
  return orderLoadAvailability(db, companyId, van.id, depot?.id, [...needs.values()], order.id);
}

export async function orderLoadAvailability(
  db: Db, companyId: string, vanId: string, depotId: string | undefined, rows: OrderLoadRow[], exceptOrderId?: string,
) {
  const ids = rows.map((row) => row.productId);
  const availability = await vanStockAvailability(db, companyId, vanId, ids, exceptOrderId);
  const depotStock = depotId ? await db.stockBatch.groupBy({
    by: ["productId"],
    where: { companyId, storeId: depotId, transferId: null, productId: { in: ids }, qty: { gt: 0 } },
    _sum: { qty: true },
  }) : [];
  const depotQty = new Map(depotStock.map((row) => [row.productId, Number(row._sum.qty ?? 0)]));
  return rows.map((row) => ({
    ...row, ...availability.get(row.productId), depotStock: qty(depotQty.get(row.productId) ?? 0),
  }));
}

export function orderLoadTransferLines(rows: OrderLoadRow[], fromVan: Record<string, number>) {
  const ids = new Set(rows.map((row) => row.productId));
  if (Object.keys(fromVan).some((id) => !ids.has(id))) fail("validation_error");

  const transferLines = [];
  for (const row of rows) {
    const selected = Object.hasOwn(fromVan, row.productId) ? fromVan[row.productId] : 0;
    if (!Number.isFinite(selected) || selected < 0 || Math.abs(qty(selected) - selected) > 1e-9 || selected > row.needed) fail("validation_error");
    const remaining = qty(row.needed - selected);
    if (selected > row.free || row.vanStock + 1e-9 < row.held) fail(`van_stock_changed: ${row.name}`, 409);
    if (remaining > row.depotStock) fail(`insufficient_stock: ${row.name} (${row.depotStock}/${remaining})`);
    if (remaining > 0) transferLines.push({ productId: row.productId, qty: remaining });
  }
  return transferLines;
}

export async function previewOrderLoad(companyId: string, saleId: string, vanId: string, status: LoadStatus = "DRAFT") {
  const load = await loadOrder(prisma, companyId, saleId, vanId, status);
  return { rows: await buildPreview(prisma, companyId, load), orderVersion: load.order.updatedAt.toISOString() };
}

export function lockSaleForStatus(db: Db, companyId: string, saleId: string, status: SaleStatus) {
  return db.$executeRaw`
    UPDATE "sales" SET "status" = "status"
    WHERE "id" = ${saleId} AND "companyId" = ${companyId}
      AND CAST("status" AS TEXT) = ${status}
  `;
}

export async function confirmAndLoadOrder(
  companyId: string,
  userId: string,
  saleId: string,
  vanId: string,
  fromVan: Record<string, number> = {},
  orderVersion?: string,
  status: LoadStatus = "DRAFT",
) {
  return prisma.$transaction(async (tx) => {
    // Read the order and its stock under locks so retries cannot load it twice.
    if (!await lockSaleForStatus(tx, companyId, saleId, status)) {
      const order = await tx.sale.findFirst({ where: { id: saleId, companyId, kind: "ORDER" }, select: { status: true } });
      if (!order) fail("not_found", 404);
      fail("bad_status", 409);
    }
    const load = await loadOrder(tx, companyId, saleId, vanId, status);
    if (orderVersion && load.order.updatedAt.toISOString() !== orderVersion) fail("order_changed", 409);
    await lockStockProducts(tx, companyId, load.order.lines.map((line) => line.productId));
    const rows = await buildPreview(tx, companyId, load);
    const transferLines = orderLoadTransferLines(rows, fromVan);
    if (transferLines.length) {
      if (!load.depot) fail("no_depot");
      const transfer = await declareTransfer(companyId, userId, {
        fromLocationId: load.depot.id, toLocationId: load.van.id,
        notes: `Commande ${load.order.number}`, lines: transferLines,
      }, { tx, sourceOrderId: saleId });
      if (transfer.status !== "CONFIRMED") fail("bad_status");
    }
    return tx.sale.update({
      where: { id: saleId },
      data: {
        status: "CONFIRMED", channel: "VAN", locationId: load.van.id,
        tourneeId: load.order.tournee?.locationId === load.van.id ? undefined : null,
      },
      include: { client: true, location: true, lines: { include: { product: true } } },
    });
  });
}

/** Latest confirmed depot delivery linked to this individual order. */
export function orderDepotTransferWhere(companyId: string, sourceOrderId: string) {
  return {
    companyId, sourceOrderId, status: "CONFIRMED" as const,
    fromLocation: { kind: "DEPOT" as const },
    toLocation: { kind: "VAN" as const },
    lines: { some: { confirmedQty: { gt: 0 } } },
  };
}
