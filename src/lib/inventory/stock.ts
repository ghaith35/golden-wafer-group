import { notifyDepotMinimum } from "@/lib/notifications/service";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export type Consumed = { batchId: string; qty: number; unitCost: number };

/// Serialize reservation checks with stock consumption on both database backends.
export async function lockStockProducts(tx: Tx, companyId: string, productIds: string[]) {
  for (const id of [...new Set(productIds)].sort()) {
    await tx.$executeRaw`UPDATE "products" SET "stockQty" = "stockQty" WHERE "companyId" = ${companyId} AND "id" = ${id}`;
  }
}

export function heldVanLines(companyId: string, locationId: string, exceptOrderId?: string) {
  return {
    sale: { companyId, locationId, kind: "ORDER", status: "CONFIRMED", location: { kind: "VAN" }, id: exceptOrderId ? { not: exceptOrderId } : undefined },
  } satisfies Prisma.SaleLineWhereInput;
}

export async function vanStockAvailability(tx: Tx, companyId: string, vanId: string, productIds: string[], exceptOrderId?: string) {
  const productId = { in: productIds };
  const stock = await tx.stockBatch.groupBy({
    by: ["productId"], where: { companyId, storeId: vanId, transferId: null, productId }, _sum: { qty: true },
  });
  const holds = await tx.saleLine.groupBy({
    by: ["productId"], where: { ...heldVanLines(companyId, vanId, exceptOrderId), productId }, _sum: { baseQty: true },
  });
  const stockByProduct = new Map(stock.map((row) => [row.productId, Number(row._sum.qty ?? 0)]));
  const heldByProduct = new Map(holds.map((row) => [row.productId, Number(row._sum.baseQty ?? 0)]));
  return new Map(productIds.map((id) => {
    const vanStock = stockByProduct.get(id) ?? 0;
    const held = heldByProduct.get(id) ?? 0;
    return [id, { vanStock, held, free: Math.max(0, Math.round((vanStock - held) * 1000) / 1000) }];
  }));
}

/// Consume qty from location batches: FIFO (createdAt) or FEFO (earliest expiry first).
/// Throws insufficient_stock. Holding batches (transferId set) are never touched.
export async function consumeStock(
  tx: Tx,
  opts: { companyId: string; locationId: string; productId: string; qty: number; fefo: boolean; orderId?: string; physicalAdjustment?: boolean; useVanStock?: boolean },
): Promise<Consumed[]> {
  await lockStockProducts(tx, opts.companyId, [opts.productId]);
  const held = opts.physicalAdjustment || opts.useVanStock ? null : await tx.saleLine.aggregate({
    where: { ...heldVanLines(opts.companyId, opts.locationId, opts.orderId), productId: opts.productId },
    _sum: { baseQty: true },
  });
  const reserved = Number(held?._sum.baseQty ?? 0);
  const batches = await tx.stockBatch.findMany({
    where: { companyId: opts.companyId, productId: opts.productId, storeId: opts.locationId, transferId: null, qty: { gt: 0 } },
    orderBy: opts.fefo
      ? [{ expiryDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }]
      : { createdAt: "asc" },
  });
  const positiveQty = batches.reduce((s, b) => s + Number(b.qty), 0);
  const available = reserved > 0 || opts.useVanStock
    ? Math.max(0, Math.min(positiveQty, await locationQty(tx, opts.companyId, opts.locationId, opts.productId) - reserved))
    : positiveQty;
  if (available < opts.qty - 1e-9) {
    throw Object.assign(new Error("insufficient_stock"), { status: 400, available, reserved });
  }
  const out: Consumed[] = [];
  let remaining = opts.qty;
  for (const b of batches) {
    if (remaining <= 1e-9) break;
    const take = Math.min(Number(b.qty), remaining);
    await tx.stockBatch.update({ where: { id: b.id }, data: { qty: { decrement: take } } });
    out.push({ batchId: b.id, qty: take, unitCost: Number(b.unitCost) });
    remaining -= take;
  }
  if (!opts.useVanStock && out.length) {
    await notifyDepotMinimum(tx, opts.companyId, opts.locationId, opts.productId, opts.qty);
  }
  return out;
}

export async function addStock(
  tx: Tx,
  opts: {
    companyId: string;
    locationId: string | null;
    transferId?: string | null;
    productId: string;
    qty: number;
    unitCost: number;
    expiryDate?: Date | null;
  },
) {
  return tx.stockBatch.create({
    data: {
      companyId: opts.companyId,
      productId: opts.productId,
      storeId: opts.locationId,
      transferId: opts.transferId ?? null,
      qty: opts.qty,
      initialQty: opts.qty,
      unitCost: opts.qty > 0 ? opts.unitCost : 0,
      expiryDate: opts.expiryDate ?? null,
    },
  });
}

export function weightedCost(consumed: Consumed[]): number {
  const qty = consumed.reduce((s, c) => s + c.qty, 0);
  if (qty <= 0) return 0;
  return consumed.reduce((s, c) => s + c.qty * c.unitCost, 0) / qty;
}

export async function locationQty(tx: Tx, companyId: string, locationId: string, productId: string): Promise<number> {
  const agg = await tx.stockBatch.aggregate({
    where: { companyId, productId, storeId: locationId, transferId: null },
    _sum: { qty: true },
  });
  return Number(agg._sum.qty ?? 0);
}
