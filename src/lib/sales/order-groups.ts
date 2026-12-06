import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { lockStockProducts } from "@/lib/inventory/stock";
import { lockSaleForStatus, orderLoadAvailability, orderLoadTransferLines } from "./order-load";
import { assertOrderConfirmationStock } from "./service";
import { declareTransfer } from "@/lib/inventory/service";

const orderSelect = {
  id: true,
  number: true,
  updatedAt: true,
  total: true,
  client: { select: { name: true } },
  location: { select: { id: true, name: true, kind: true } },
  lines: {
    select: {
      productId: true,
      baseQty: true,
      product: { select: {
        name: true, reference: true, baseUnit: { select: { name: true } },
        conversions: { where: { factor: { gt: 1 } }, orderBy: { factor: "asc" }, take: 1, select: { factor: true, unit: { select: { name: true } } } },
      } },
    },
  },
} satisfies Prisma.SaleSelect;

type GroupOrder = Prisma.SaleGetPayload<{ select: typeof orderSelect }>;
type ProductTotal = { id: string; name: string; reference: string | null; unit: string | null; quantity: number; pack?: { name: string; factor: number } };

function summarize(orders: GroupOrder[]) {
  const products = new Map<string, ProductTotal>();
  const includedOrders = orders.map((order) => {
    const quantities = new Map<string, number>();
    for (const { productId, product, baseQty } of order.lines) {
      const pack = product.conversions[0];
      const row = products.get(productId) ?? {
        id: productId, name: product.name, reference: product.reference, unit: product.baseUnit?.name ?? null, quantity: 0,
        ...(pack ? { pack: { name: pack.unit.name, factor: Number(pack.factor) } } : {}),
      };
      const quantity = Number(baseQty);
      row.quantity = Math.round((row.quantity + quantity) * 1000) / 1000;
      products.set(productId, row);
      quantities.set(productId, Math.round(((quantities.get(productId) ?? 0) + quantity) * 1000) / 1000);
    }
    return {
      id: order.id, number: order.number, version: order.updatedAt.toISOString(),
      client: order.client?.name ?? null, location: order.location?.name ?? null,
      locationId: order.location?.id ?? null, total: Number(order.total),
      items: [...quantities].map(([productId, quantity]) => ({ productId, quantity })),
    };
  });
  return { orders: includedOrders, products: [...products.values()] };
}

type Summary = ReturnType<typeof summarize>;
// Older saved groups recorded the destination name only.
type DepotLoad = {
  vanName: string;
  products: { productId: string; quantity: number }[];
};
export type OrderGroupSummary = Omit<Summary, "orders"> & {
  depotLoad?: DepotLoad;
  orders: (Omit<Summary["orders"][number], "locationId"> & { locationId?: string | null })[];
};
export type SavedOrderGroup = { id: string; createdAt: string; summary: OrderGroupSummary };

function changed(): never {
  throw Object.assign(new Error("order_changed"), { status: 409 });
}

async function loadDrafts(db: Prisma.TransactionClient, companyId: string, ids: string[]) {
  const orders = await db.sale.findMany({
    where: { id: { in: ids }, companyId, kind: "ORDER", status: "DRAFT" },
    select: orderSelect,
    orderBy: { id: "asc" },
  });
  if (orders.length !== ids.length) changed();
  return orders;
}

export async function previewOrderGroup(companyId: string, ids: string[]) {
  return summarize(await loadDrafts(prisma, companyId, ids));
}

async function groupLoad(db: Prisma.TransactionClient, companyId: string, orders: GroupOrder[], vanId: string) {
  const [van, depot, settings] = await Promise.all([
    db.store.findFirst({
      where: { id: vanId, companyId, kind: "VAN", isActive: true },
      select: { id: true, name: true, kind: true, user: { select: { role: true } } },
    }),
    db.store.findFirst({ where: { companyId, kind: "DEPOT", isActive: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } }),
    db.companySettings.findUnique({ where: { companyId }, select: { pieceSalesEnabled: true } }),
  ]);
  if (!van || van.user?.role === "Vendeur") throw Object.assign(new Error("bad_van"), { status: 400 });
  const rows = summarize(orders).products.map((product) => ({
    productId: product.id, name: product.name, baseUnit: product.unit ?? "", needed: product.quantity,
    vanStock: 0, held: 0, free: 0, depotStock: 0, pack: product.pack,
    packFactor: settings?.pieceSalesEnabled === false ? product.pack?.factor ?? null : null,
  }));
  return { van, depot, rows: await orderLoadAvailability(db, companyId, van.id, depot?.id, rows) };
}

export async function previewOrderGroupLoad(companyId: string, versions: Record<string, string>, vanId: string) {
  const orders = await loadDrafts(prisma, companyId, Object.keys(versions));
  if (orders.some((order) => order.updatedAt.toISOString() !== versions[order.id])) changed();
  const { rows } = await groupLoad(prisma, companyId, orders, vanId);
  return { rows };
}

export async function confirmOrderGroup(companyId: string, userId: string, id: string, versions: Record<string, string>, vanId?: string, fromVan: Record<string, number> = {}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.orderConfirmationGroup.findUnique({ where: { id } });
    if (existing?.companyId === companyId && existing.createdById === userId) return existing;
    if (existing) changed();

    const ids = Object.keys(versions).sort();
    for (const saleId of ids) {
      if (!await lockSaleForStatus(tx, companyId, saleId, "DRAFT")) {
        const saved = await tx.orderConfirmationGroup.findUnique({ where: { id } });
        if (saved?.companyId === companyId && saved.createdById === userId) return saved;
        changed();
      }
    }
    const orders = await loadDrafts(tx, companyId, ids);
    if (orders.some((order) => order.updatedAt.toISOString() !== versions[order.id])) changed();

    await lockStockProducts(tx, companyId, orders.flatMap((order) => order.lines.map((line) => line.productId)));
    if (vanId) {
      const { van, depot, rows } = await groupLoad(tx, companyId, orders, vanId);
      const lines = orderLoadTransferLines(rows, fromVan);
      if (lines.length) {
        if (!depot) throw Object.assign(new Error("no_depot"), { status: 400 });
        const transfer = await declareTransfer(companyId, userId, {
          fromLocationId: depot.id, toLocationId: van.id, notes: `Commandes ${id.slice(0, 8)}`, lines,
        }, { tx });
        if (transfer.status !== "CONFIRMED") throw Object.assign(new Error("bad_status"), { status: 409 });
      }
      for (const order of orders) {
        await assertOrderConfirmationStock(tx, companyId, { ...order, location: van });
        await tx.sale.update({ where: { id: order.id }, data: {
          status: "CONFIRMED", channel: "VAN", locationId: van.id,
          ...(order.location?.id !== van.id ? { tourneeId: null } : {}),
        } });
        order.location = van;
      }
      const summary = {
        ...summarize(orders),
        depotLoad: { vanName: van.name, products: lines.map(({ productId, qty }) => ({ productId, quantity: qty })) },
      };
      return tx.orderConfirmationGroup.create({ data: { id, companyId, createdById: userId, summary } });
    }
    const depotLines = orders.filter((order) => order.location?.kind !== "VAN").flatMap((order) => order.lines);
    if (depotLines.length) await assertOrderConfirmationStock(tx, companyId, { id: "", location: null, lines: depotLines });
    for (const order of orders) {
      if (order.location?.kind === "VAN") await assertOrderConfirmationStock(tx, companyId, order);
      await tx.sale.update({ where: { id: order.id }, data: { status: "CONFIRMED" } });
    }
    return tx.orderConfirmationGroup.create({ data: { id, companyId, createdById: userId, summary: summarize(orders) } });
  });
}
