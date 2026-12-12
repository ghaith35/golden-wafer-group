import { assertSaleDebtCanChange } from "@/lib/debts/client-payments";
import { notifyAdmin, notifySale } from "@/lib/notifications/service";
import { readLibrary, issuedReceipt } from "@/lib/tickets/design";
import type { Prisma } from "@prisma/client";
import { priceForQty, qtyUnitKey } from "@/lib/pricing";
import { prisma } from "@/lib/db";
import { getOrCreateSettings } from "@/lib/settings/helpers";
import { nextDocNumber, ensureSeasonFor } from "@/lib/docs/sequences";
import { consumeStock, addStock, lockStockProducts, vanStockAvailability, weightedCost } from "@/lib/inventory/stock";
import { z } from "zod";
import { applyThreePack } from "@/lib/threepack/service";
import { orderSchema, ticketSchema, deliverSchema, clientReturnSchema } from "@/lib/sales/validation";
import { algiersDayKey, algiersDayRange } from "@/lib/tournees/days";
import { pickCurrentTour } from "@/lib/tournees/day-tours";
import { lockSaleForStatus } from "@/lib/sales/order-load";
import { isStaffOrderDraft } from "@/lib/sales/staff-order-draft";

type OrderInput = z.infer<typeof orderSchema>;
type TicketInput = z.infer<typeof ticketSchema>;
type DeliverInput = z.infer<typeof deliverSchema>;
type ReturnInput = z.infer<typeof clientReturnSchema>;

const SERIES = { ORDER: "CMD", DELIVERY: "BL", INVOICE: "FAC", TICKET: "TCK" } as const;

type OrderAction = { actorId?: string; staffUserId?: string; orderVersion?: string; before?: Date };

type StaffDraftAction = {
  userId: string;
  version: string | null;
  opId: string;
  deviceId?: string;
};
type StaffDraftKind = "order-draft-update" | "order-draft-delete";
type StaffDraftResult = { id: string };

async function hasDraftReceipt(
  db: Prisma.TransactionClient, companyId: string, saleId: string, kind: StaffDraftKind, opId: string,
) {
  const row = await db.syncOp.findUnique({ where: { companyId_opId: { companyId, opId } } });
  return row?.kind === kind && row.status === "APPLIED" && row.resultId === saleId;
}

function recordDraftReceipt(
  db: Prisma.TransactionClient, companyId: string, saleId: string, kind: StaffDraftKind, action: StaffDraftAction,
) {
  return db.syncOp.create({
    data: { companyId, deviceId: action.deviceId, opId: action.opId, kind, status: "APPLIED", resultId: saleId },
  });
}

type StaffDraftOrder = Parameters<typeof isStaffOrderDraft>[0] & {
  location: Parameters<typeof isStaffOrderDraft>[2];
};

function checkStaffDraft(order: StaffDraftOrder, action: StaffDraftAction) {
  checkOrderAction(order, { staffUserId: action.userId });
  if (order.createdById !== action.userId) throw Object.assign(new Error("forbidden"), { status: 403 });
  if (!isStaffOrderDraft(order, action.userId, order.location)) {
    throw Object.assign(new Error("order_draft_locked"), { status: 409 });
  }
  if (action.version === null ? +order.updatedAt !== +order.createdAt : order.updatedAt.toISOString() !== action.version) {
    throw Object.assign(new Error("order_draft_changed"), { status: 409 });
  }
}

function checkOrderAction(order: { location: { kind: string; userId: string | null } | null; updatedAt: Date }, action: OrderAction) {
  if (action.staffUserId && (order.location?.kind !== "VAN" || order.location.userId !== action.staffUserId)) {
    throw Object.assign(new Error("forbidden"), { status: 403 });
  }
  if (action.orderVersion ? order.updatedAt.toISOString() !== action.orderVersion : action.before && order.updatedAt > action.before) {
    throw Object.assign(new Error("order_changed"), { status: 409 });
  }
}

async function assertVanOrderStock(
  tx: Prisma.TransactionClient, companyId: string, vanId: string, orderId: string,
  lines: { productId: string; baseQty: Prisma.Decimal | number }[],
) {
  const needs = new Map<string, number>();
  for (const line of lines) needs.set(line.productId, (needs.get(line.productId) ?? 0) + Number(line.baseQty));
  const ids = [...needs.keys()];
  await lockStockProducts(tx, companyId, ids);
  const availability = await vanStockAvailability(tx, companyId, vanId, ids, orderId);
  const missing = ids.filter((id) => needs.get(id)! > availability.get(id)!.free + 1e-9);
  if (missing.length) {
    const products = await tx.product.findMany({ where: { companyId, id: { in: missing } }, select: { id: true, name: true } });
    const short = products.map(({ id, name }) => ({ name, need: needs.get(id), have: availability.get(id)!.free }));
    throw Object.assign(new Error("insufficient_stock"), { status: 400, short });
  }
}

type PricedLine = {
  productId: string;
  unitId: string | null;
  qty: number;
  baseQty: number;
  unitPrice: number;
  remise: number;
  lineTotal: number;
  /// 3pack gift line (price 0, stock still deducted).
  isBonus?: boolean;
  bonusRuleId?: string | null;
  /// Price typed by hand (explicit unitPrice) — price deals never override it.
  manualPrice?: boolean;
};

/// Resolve lines: tier price (explicit → client tier → salePrice), conversions → baseQty.
async function priceLines(
  companyId: string,
  clientTierId: string | null,
  tierId: string | null,
  lines: Array<{ productId: string; unitId?: string | null; qty: number; unitPrice?: number | null; priceLocked?: boolean; remise?: number; bonusRuleId?: string | null }>,
  allowRemise: boolean,
  allowPieces = true,
  pricingMode?: OrderInput["pricingMode"],
): Promise<{ priced: PricedLine[]; tierId: string | null }> {
  const productIds = [...new Set(lines.map((l) => l.productId))];
  const products = await prisma.product.findMany({
    where: { id: { in: productIds }, companyId },
    include: { tierPrices: true, qtyTiers: true },
  });
  if (products.length !== productIds.length) throw Object.assign(new Error("bad_product"), { status: 400 });

  let tier: { id: string } | null = null;
  const wantedTier = pricingMode === "category" ? tierId
    : pricingMode === "quantity" ? clientTierId : tierId ?? clientTierId;
  if (wantedTier) {
    tier = await prisma.priceTier.findFirst({ where: { id: wantedTier, companyId } });
    if (!tier) throw Object.assign(new Error("bad_tier"), { status: 400 });
  }

  const conversions = await prisma.productUnitConversion.findMany({ where: { productId: { in: productIds } } });
  const priced = lines.map((l) => {
    const p = products.find((x) => x.id === l.productId)!;
    // Colisage-only rule (pieceSalesEnabled OFF): packed products sell by
    // whole packs — loose pieces are rejected here, not just hidden in the
    // UI, so the APK/sync path is covered too.
    if (!allowPieces) {
      const convs = conversions.filter((x) => x.productId === l.productId);
      const soldIsBase = !l.unitId || (!!p.baseUnitId && l.unitId === p.baseUnitId);
      const ok = soldIsBase
        ? convs.some((x) => Number(x.factor) < 1) // base is itself a pack
        : convs.some((x) => x.unitId === l.unitId && Number(x.factor) > 1);
      if (!ok && (convs.some((x) => Number(x.factor) > 1) || convs.some((x) => Number(x.factor) < 1))) {
        throw Object.assign(new Error("piece_sale_forbidden"), { status: 400 });
      }
    }
    let factor = 1;
    // The base unit is factor 1 by definition — it has no conversion row.
    if (l.unitId && l.unitId !== p.baseUnitId) {
      const c = conversions.find((x) => x.productId === l.productId && x.unitId === l.unitId);
      if (!c) throw Object.assign(new Error("bad_unit"), { status: 400 });
      factor = Number(c.factor);
      // Sub-base units (1 piece = 1/N base) normalize to exact 1/N.
      if (factor < 1) factor = 1 / Math.round(1 / factor);
    }
    const auto = priceForQty({
      tierPrices: p.tierPrices,
      salePrice: p.salePrice,
      rungs: pricingMode === "category" ? undefined
        : p.qtyTiers?.map((r) => ({ unitKey: r.unitKey, minQty: Number(r.minQty), tierId: r.tierId })),
      unitKey: qtyUnitKey(l.unitId, p.baseUnitId),
      qty: l.qty,
      factor,
      fallbackTierId: tier?.id ?? null,
    });
    // 3pack gift lines (only the offline phone sends them) are always free.
    const isBonus = !!l.bonusRuleId;
    const explicitPrice = !pricingMode || l.priceLocked === true ? l.unitPrice : undefined;
    const unitPrice = isBonus ? 0 : explicitPrice ?? auto.unitPrice;
    const remise = isBonus ? 0 : l.remise ?? 0;
    if (remise > 0 && !allowRemise) throw Object.assign(new Error("remise_disabled"), { status: 400 });
    return {
      productId: l.productId,
      unitId: l.unitId ?? null,
      qty: l.qty,
      baseQty: l.qty * factor,
      unitPrice,
      remise,
      lineTotal: Math.max(0, l.qty * unitPrice - remise),
      ...(isBonus ? { isBonus: true, bonusRuleId: l.bonusRuleId ?? null } : {}),
      ...(!isBonus && explicitPrice != null ? { manualPrice: true } : {}),
    };
  });
  return { priced, tierId: tier?.id ?? null };
}

/// Money tolerance: anything within half a centime is float dust from price
/// divisions (e.g. 1150/12), never a real overpayment. Only paying MORE than
/// the invoice total raises `overpaid`.
const MONEY_EPS = 0.005;
const isOverpaid = (paid: number, total: number): boolean => paid - total > MONEY_EPS;
const ticketMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

function ticketPaid(received: number | null | undefined, fallback: number, total: number, allowChange = false) {
  const amount = received ?? fallback;
  if (!Number.isFinite(amount) || amount < 0) throw Object.assign(new Error("validation_error"), { status: 400 });
  const paid = ticketMoney(amount);
  if (isOverpaid(paid, total)) {
    if (allowChange) return total;
    throw Object.assign(new Error("overpaid"), { status: 400 });
  }
  return paid;
}

function checkDriverTicket(
  sale: { kind: string; channel: string; createdById: string | null; confirmedAt: Date | null; location: { kind: string; userId: string | null } | null },
  userId: string,
  allowConfirmed = false,
) {
  if (sale.kind !== "TICKET" || sale.channel !== "VAN" || sale.location?.kind !== "VAN"
    || (sale.createdById !== userId && sale.location.userId !== userId)) {
    throw Object.assign(new Error("forbidden"), { status: 403 });
  }
  if (sale.confirmedAt && !allowConfirmed) throw Object.assign(new Error("ticket_confirmed"), { status: 403 });
}

/// Credit guard: unpaid amounts need credit ON + client. A positive ceiling
/// caps the debt; 0 means unlimited (no cap).
async function checkCredit(
  companyId: string,
  clientId: string | null,
  due: number,
  settings: { creditSalesEnabled: boolean; debtTrackingEnabled: boolean },
  db: Prisma.TransactionClient = prisma,
  editingTicketId?: string,
) {
  if (due <= 1e-9) return;
  if (!settings.creditSalesEnabled) throw Object.assign(new Error("cash_only"), { status: 400 });
  if (!settings.debtTrackingEnabled) throw Object.assign(new Error("debt_disabled"), { status: 400 });
  if (!clientId) throw Object.assign(new Error("client_required"), { status: 400 });
  const client = await db.customer.findFirst({ where: { id: clientId, companyId } });
  if (!client) throw Object.assign(new Error("bad_client"), { status: 400 });
  const limit = Number(client.creditLimit);
  if (limit > 0) {
    const pending = await db.sale.aggregate({
      where: { companyId, clientId, sameDayPaymentPending: true, status: "DELIVERED", id: { not: editingTicketId } },
      _sum: { total: true, paid: true },
    });
    const exposure = Number(pending._sum.total ?? 0) - Number(pending._sum.paid ?? 0);
    if (Number(client.balance) + exposure + due > limit + 1e-9) {
      throw Object.assign(new Error("credit_limit_exceeded"), { status: 400 });
    }
  }
}

export async function createOrder(
  companyId: string,
  input: OrderInput,
  opts?: { portal?: boolean; createdBy?: string; opId?: string | null; occurredAt?: Date | null; live?: boolean },
) {
  const settings = await getOrCreateSettings(companyId);
  const client = await prisma.customer.findFirst({ where: { id: input.clientId, companyId } });
  if (!client || !client.isActive) throw Object.assign(new Error("bad_client"), { status: 400 });

  const { priced: priced0, tierId } = await priceLines(companyId, client.tierId, input.tierId ?? null, input.lines, settings.remiseEnabled, settings.pieceSalesEnabled, input.pricingMode);
  // 3pack: portal orders never earn gifts; sync ops (opId) keep the phone's capped gifts.
  const priced = await applyThreePack(companyId, opts?.portal ? { threePackEnabled: false } : settings, priced0, {
    fromSync: !input.pricingMode && !!opts?.opId && !opts.live,
  });
  const linesTotal = priced.reduce((s, l) => s + l.lineTotal, 0);
  const total = Math.max(0, linesTotal - (input.remise ?? 0));
  if ((input.remise ?? 0) > 0 && !settings.remiseEnabled) throw Object.assign(new Error("remise_disabled"), { status: 400 });
  const paid = input.paid ?? 0;
  if (isOverpaid(paid, total)) throw Object.assign(new Error("overpaid"), { status: 400 });
  // No credit check here: a DRAFT order is a pure product request — the
  // client owes nothing yet. The money guard runs at deliver (which books
  // the debt), where it belongs.

  const date = opts?.occurredAt ?? new Date();
  const season = await ensureSeasonFor(companyId, date);
  // Van attribution: orders taken by a vendeur carry their van (sidebar,
  // van loading, debts). Validated when present, otherwise plain depot order.
  let locationId: string | null = null;
  let salesVanId: string | null = null;
  if (input.locationId) {
    const loc = await prisma.store.findFirst({ where: { id: input.locationId, companyId }, include: { user: { select: { role: true } } } });
    if (!loc) throw Object.assign(new Error("bad_location"), { status: 400 });
    locationId = loc.id;
    if (loc.kind === "VAN" && loc.userId === opts?.createdBy && loc.user?.role === "Vendeur") salesVanId = loc.id;
  }
  return prisma.$transaction(async (tx) => {
    const number = await nextDocNumber(tx, companyId, "sale_order", date.getFullYear(), SERIES.ORDER);
    const now = new Date();
    const order = await tx.sale.create({
      data: {
        companyId,
        seasonId: season.id,
        kind: "ORDER",
        status: "DRAFT",
        channel: input.channel ?? (locationId ? "VAN" : "DEPOT"),
        number,
        clientId: client.id,
        locationId,
        salesVanId,
        tierId,
        tourneeId: input.tourneeId ?? null,
        isPortal: opts?.portal ?? false,
        createdById: opts?.createdBy ?? null,
        staffDraftEditable: !!opts?.createdBy && !opts.portal,
        orderPricingMode: input.pricingMode,
        opId: opts?.opId ?? null,
        remise: input.remise ?? 0,
        total,
        paid,
        notes: input.notes ?? null,
        date,
        createdAt: now,
        updatedAt: now,
        lines: {
          create: priced.map((l) => ({
            productId: l.productId,
            unitId: l.unitId,
            qty: l.qty,
            baseQty: l.baseQty,
            unitPrice: l.unitPrice,
            remise: l.remise,
            lineTotal: l.lineTotal,
            isBonus: !!l.isBonus,
            bonusRuleId: l.bonusRuleId ?? null,
          })),
        },
      },
      include: { lines: { include: { product: true } }, client: true },
    });
    if (opts?.createdBy && !opts.portal) await notifySale(tx, order, "order");
    return order;
  });
}

/// Replaces the lines and re-prices them, keeping the order's identity and assignment.
export async function updateOrder(
  companyId: string, saleId: string, input: Partial<OrderInput> & Pick<OrderInput, "lines">, staff?: StaffDraftAction, actorId = staff?.userId,
): Promise<StaffDraftResult> {
  const kind = "order-draft-update";
  if (staff && await hasDraftReceipt(prisma, companyId, saleId, kind, staff.opId)) return { id: saleId };
  const order = await prisma.sale.findFirst({ where: { id: saleId, companyId, kind: "ORDER" }, include: { location: true } });
  if (!order) throw Object.assign(new Error("not_found"), { status: 404 });
  if (staff) {
    try {
      checkStaffDraft(order, staff);
    } catch (e) {
      if (await hasDraftReceipt(prisma, companyId, saleId, kind, staff.opId)) return { id: saleId };
      throw e;
    }
  }
  const status = order.status;
  if (status !== "DRAFT" && status !== "CONFIRMED") throw Object.assign(new Error("bad_status"), { status: 400 });
  const settings = await getOrCreateSettings(companyId);
  const clientId = staff ? order.clientId : input.clientId;
  const client = clientId ? await prisma.customer.findFirst({ where: { id: clientId, companyId } }) : null;
  if (!client) throw Object.assign(new Error("bad_client"), { status: 400 });
  const remise = staff ? Number(order.remise) : input.remise ?? 0;
  if (remise > 0 && !settings.remiseEnabled) throw Object.assign(new Error("remise_disabled"), { status: 400 });
  const savedPricingMode = order.orderPricingMode === "category" || order.orderPricingMode === "quantity" ? order.orderPricingMode : undefined;
  const pricingMode = input.pricingMode ?? (staff ? savedPricingMode : undefined);
  const orderTierId = staff && !input.pricingMode ? order.tierId : input.tierId ?? null;
  const { priced: priced0, tierId } = await priceLines(companyId, client.tierId, orderTierId, input.lines, settings.remiseEnabled, settings.pieceSalesEnabled, pricingMode);
  const priced = await applyThreePack(companyId, settings, priced0, { fromSync: false });
  const total = Math.max(0, priced.reduce((x, l) => x + l.lineTotal, 0) - remise);
  const paid = staff ? Number(order.paid) : input.paid ?? Number(order.paid ?? 0);
  if (isOverpaid(paid, total)) throw Object.assign(new Error("overpaid"), { status: 400 });
  return prisma.$transaction(async (tx) => {
    const locked = await lockSaleForStatus(tx, companyId, saleId, status);
    if (staff && await hasDraftReceipt(tx, companyId, saleId, kind, staff.opId)) return { id: saleId };
    if (!locked) throw Object.assign(new Error(staff ? "order_draft_locked" : "bad_status"), { status: 409 });
    const current = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { location: true } });
    if (staff) checkStaffDraft(current, staff);
    if (+current.updatedAt !== +order.updatedAt) throw Object.assign(new Error("order_changed"), { status: 409 });
    if (status === "CONFIRMED" && order.location?.kind === "VAN") {
      await assertVanOrderStock(tx, companyId, order.location.id, saleId, priced);
    }
    await tx.saleLine.deleteMany({ where: { saleId } });
    const updated = await tx.sale.update({
      where: { id: saleId },
      data: {
        clientId: client.id,
        tierId,
        orderPricingMode: pricingMode ?? null,
        remise,
        total,
        paid,
        notes: input.notes ?? null,
        staffDraftEditable: !!staff,
        updatedAt: new Date(Math.max(Date.now(), +current.updatedAt + 1)),
        lines: {
          create: priced.map((l) => ({
            productId: l.productId, unitId: l.unitId, qty: l.qty, baseQty: l.baseQty,
            unitPrice: l.unitPrice, remise: l.remise, lineTotal: l.lineTotal,
            isBonus: !!l.isBonus, bonusRuleId: l.bonusRuleId ?? null,
          })),
        },
      },
      include: { lines: { include: { product: true } }, client: true },
    });
    if (staff) await recordDraftReceipt(tx, companyId, saleId, kind, staff);
    if (actorId) await notifySale(tx, updated, "edited", actorId, { previousTotal: Number(order.total) });
    return updated;
  });
}

export async function deleteStaffDraft(companyId: string, saleId: string, staff: StaffDraftAction) {
  const kind = "order-draft-delete";
  if (await hasDraftReceipt(prisma, companyId, saleId, kind, staff.opId)) return { id: saleId };
  return prisma.$transaction(async (tx) => {
    const locked = await lockSaleForStatus(tx, companyId, saleId, "DRAFT");
    if (await hasDraftReceipt(tx, companyId, saleId, kind, staff.opId)) return { id: saleId };
    if (!locked) throw Object.assign(new Error("order_draft_locked"), { status: 409 });
    const order = await tx.sale.findUniqueOrThrow({
      where: { id: saleId }, include: { location: true, _count: { select: { children: true, returns: true } } },
    });
    checkStaffDraft(order, staff);
    if (order._count.children || order._count.returns) {
      throw Object.assign(new Error("order_draft_locked"), { status: 409 });
    }
    await notifySale(tx, { ...order, updatedAt: new Date() }, "cancelled", staff.userId, {}, "/commandes");
    await tx.sale.delete({ where: { id: saleId } });
    await recordDraftReceipt(tx, companyId, saleId, kind, staff);
    return { id: saleId };
  });
}

/// Admin delete of an order that never turned into a delivery/invoice.
export async function deleteOrder(companyId: string, saleId: string) {
  const order = await prisma.sale.findFirst({
    where: { id: saleId, companyId, kind: "ORDER" },
    include: { children: { select: { id: true } } },
  });
  if (!order) throw Object.assign(new Error("not_found"), { status: 404 });
  if (order.status === "DELIVERED" || order.status === "INVOICED" || order.children.length > 0) {
    throw Object.assign(new Error("bad_status"), { status: 400 });
  }
  if (Number(order.paid ?? 0) > 0) throw Object.assign(new Error("has_payment"), { status: 400 });
  await prisma.sale.delete({ where: { id: saleId } });
  return { ok: true };
}

export async function assertOrderConfirmationStock(
  tx: Prisma.TransactionClient,
  companyId: string,
  order: { id: string; location: { id: string; kind: string } | null; lines: { productId: string; baseQty: Prisma.Decimal; product: { name: string } }[] },
) {
  if (order.location?.kind === "VAN") {
    await assertVanOrderStock(tx, companyId, order.location.id, order.id, order.lines);
    return;
  }

  // Legacy confirmation for depot orders checks company-wide stock.
  const needs = new Map<string, { name: string; need: number }>();
  for (const line of order.lines) {
    const entry = needs.get(line.productId) ?? { name: line.product.name, need: 0 };
    entry.need += Number(line.baseQty);
    needs.set(line.productId, entry);
  }
  await lockStockProducts(tx, companyId, [...needs.keys()]);
  const products = await tx.product.findMany({ where: { companyId, id: { in: [...needs.keys()] } }, select: { id: true, stockQty: true } });
  const short = products.map((p) => ({ productId: p.id, ...needs.get(p.id)!, have: Number(p.stockQty) })).filter((p) => p.have + 1e-9 < p.need);
  if (short.length) throw Object.assign(new Error("insufficient_stock"), { status: 400, short });
}

export async function confirmOrder(companyId: string, saleId: string) {
  const order = await prisma.sale.findFirst({
    where: { id: saleId, companyId, kind: "ORDER" },
    include: { location: true, lines: { include: { product: { select: { name: true } } } } },
  });
  if (!order) throw Object.assign(new Error("not_found"), { status: 404 });
  if (order.status !== "DRAFT") throw Object.assign(new Error("bad_status"), { status: 400 });
  return prisma.$transaction(async (tx) => {
    if (!await lockSaleForStatus(tx, companyId, saleId, "DRAFT")) throw Object.assign(new Error("bad_status"), { status: 409 });
    const current = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, select: { updatedAt: true } });
    if (+current.updatedAt !== +order.updatedAt) throw Object.assign(new Error("order_changed"), { status: 409 });
    await assertOrderConfirmationStock(tx, companyId, order);
    return tx.sale.update({ where: { id: order.id }, data: { status: "CONFIRMED" } });
  });
}

/// Deliver an order: consume stock, snapshot COGS, create BL, book client debt.
export async function deliverOrder(companyId: string, saleId: string, locationId: string, extraPaid = 0, opts?: OrderAction & { opId?: string; at?: Date; deliveredById?: string }) {
  const settings = await getOrCreateSettings(companyId);
  const order = await prisma.sale.findFirst({
    where: { id: saleId, companyId, kind: "ORDER" },
    include: { lines: true, client: true, location: true, tournee: { select: { locationId: true } } },
  });
  if (!order) throw Object.assign(new Error("not_found"), { status: 404 });
  checkOrderAction(order, opts ?? {});
  if (order.status !== "CONFIRMED") throw Object.assign(new Error("bad_status"), { status: 400 });
  if (order.location?.kind === "VAN" && order.locationId !== locationId) throw Object.assign(new Error("order_wrong_van"), { status: 409 });
  const location = await prisma.store.findFirst({ where: { id: locationId, companyId, isActive: true } });
  if (!location) throw Object.assign(new Error("bad_location"), { status: 400 });

  const paid = Number(order.paid) + extraPaid;
  if (isOverpaid(paid, Number(order.total))) throw Object.assign(new Error("overpaid"), { status: 400 });
  await checkCredit(companyId, order.clientId, Number(order.total) - paid, settings);

  const date = opts?.at && !Number.isNaN(opts.at.getTime()) ? opts.at : new Date();
  const season = await ensureSeasonFor(companyId, date);
  return prisma.$transaction(async (tx) => {
    if (!await lockSaleForStatus(tx, companyId, order.id, "CONFIRMED")) {
      throw Object.assign(new Error("bad_status"), { status: 409 });
    }
    const current = await tx.sale.findUniqueOrThrow({ where: { id: order.id }, select: { updatedAt: true, location: true } });
    if (+current.updatedAt !== +order.updatedAt) throw Object.assign(new Error("order_changed"), { status: 409 });
    checkOrderAction(current, opts ?? {});
    await lockStockProducts(tx, companyId, order.lines.map((line) => line.productId));
    const number = await nextDocNumber(tx, companyId, "sale_delivery", date.getFullYear(), SERIES.DELIVERY);
    const tourneeId = order.tournee?.locationId === locationId ? order.tourneeId : null;

    const costs: number[] = [];
    for (const l of order.lines) {
      const consumed = await consumeStock(tx, {
        companyId,
        locationId,
        productId: l.productId,
        qty: Number(l.baseQty),
        fefo: settings.expiryEnabled,
        useVanStock: location.kind === "VAN",
      });
      costs.push(weightedCost(consumed));
      await tx.product.update({ where: { id: l.productId }, data: { stockQty: { decrement: Number(l.baseQty) } } });
    }

    const delivery = await tx.sale.create({
      data: {
        companyId,
        seasonId: season.id,
        kind: "DELIVERY",
        status: "DELIVERED",
        channel: location.kind === "VAN" ? "VAN" : "DEPOT",
        number,
        clientId: order.clientId,
        locationId,
        tierId: order.tierId,
        tourneeId,
        sourceId: order.id,
        createdById: order.createdById,
        deliveredById: opts?.deliveredById ?? opts?.staffUserId ?? null,
        salesVanId: order.salesVanId,
        opId: opts?.opId ?? null,
        remise: order.remise,
        total: order.total,
        paid,
        notes: order.notes,
        date,
        lines: {
          create: order.lines.map((l, i) => ({
            productId: l.productId,
            unitId: l.unitId,
            qty: l.qty,
            baseQty: l.baseQty,
            unitPrice: l.unitPrice,
            remise: l.remise,
            lineTotal: l.lineTotal,
            isBonus: !!l.isBonus,
            bonusRuleId: l.bonusRuleId ?? null,
            unitCost: costs[i] ?? 0,
          })),
        },
      },
      include: { lines: { include: { product: true } }, client: true },
    });

    await tx.sale.update({ where: { id: order.id }, data: { status: "DELIVERED", locationId, channel: delivery.channel, tourneeId, paid } });
    const due = Number(order.total) - paid;
    if (due > 1e-9 && order.clientId && settings.debtTrackingEnabled) {
      await tx.customer.update({ where: { id: order.clientId }, data: { balance: { increment: due } } });
    }
    if (tourneeId && order.clientId) {
      const stop = await tx.tourneeStop.findUnique({
        where: { tourneeId_clientId: { tourneeId, clientId: order.clientId } },
      });
      if (stop) {
        await tx.tourneeStop.update({
          where: { id: stop.id },
          data: { visited: true, sold: true, total: { increment: Number(order.total) } },
        });
      }
    }
    await notifySale(tx, delivery, "delivered", opts?.deliveredById);
    return delivery;
  });
}

/// Immediate van/POS/depot ticket: stock out + cash + debt in one step.
export async function createTicket(
  companyId: string,
  userId: string,
  input: TicketInput,
  opts?: { opId?: string | null; occurredAt?: Date | null; live?: boolean; receiptEdition?: number; receiptLogo?: string },
) {
  const settings = await getOrCreateSettings(companyId);
  const channel = input.channel ?? "VAN";
  if (channel === "POS" && !settings.posEnabled) throw Object.assign(new Error("pos_disabled"), { status: 400 });

  // Role rules: Livreurs sell on their tournée van (one driver may run a
  // different van each day of the weekly round, so no single-van binding
  // for them — the open tournée scopes the sale). Vendeurs in LOCKED mode
  // sell only from their assigned van.
  const actor = await prisma.user.findFirst({ where: { id: userId, companyId }, include: { assignedVans: { select: { id: true } } } });
  if (actor && actor.role === "Vendeur" && settings.vanBindingMode === "LOCKED" && channel === "VAN") {
    const allowed = actor.assignedVans.some((v) => v.id === input.locationId);
    if (!allowed) throw Object.assign(new Error("van_not_assigned"), { status: 403 });
  }

  // Journée = today. A van sale that still references another day's tour (an
  // older phone build, or the picked day's tour) is re-attached to today's
  // journée; the picked tour is kept only as the client-list reference.
  if (input.tourneeId && channel === "VAN" && actor?.role !== "Admin" && !opts?.occurredAt) {
    const ref = await prisma.tournee.findFirst({ where: { id: input.tourneeId, companyId }, select: { date: true } });
    if (ref && algiersDayKey(new Date(ref.date)) !== algiersDayKey(new Date())) {
      const todays = await prisma.tournee.findMany({
        where: { companyId, locationId: input.locationId, status: "OPEN", date: algiersDayRange(new Date()) },
        select: { id: true, slot: true, createdAt: true, startedAt: true, finishedAt: true, status: true },
      });
      input = { ...input, listTourneeId: input.listTourneeId ?? input.tourneeId, tourneeId: pickCurrentTour(todays)?.id ?? null };
    }
  }

  const location = await prisma.store.findFirst({ where: { id: input.locationId, companyId } });
  if (!location) throw Object.assign(new Error("bad_location"), { status: 400 });

  const client = input.clientId
    ? await prisma.customer.findFirst({ where: { id: input.clientId, companyId } })
    : null;
  if (input.clientId && (!client || !client.isActive)) throw Object.assign(new Error("bad_client"), { status: 400 });

  // QR rule on van sales only: the main depot (and POS/depot channels)
  // never requires a client QR scan — no QR round exists there.
  let offList = false;
  if (channel === "VAN" && location.kind === "VAN" && client) {
    if (!input.qrScanned) {
      if (location.qrSellRequired) throw Object.assign(new Error("qr_required"), { status: 400 });
      offList = true;
    }
    // Off-tournée sale: open tournee for this van today missing this client.
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // A van can run two tours a day: off-tour only if NONE of today's open
    // tours has this client.
    const tournees = await prisma.tournee.findMany({
      where: { companyId, locationId: location.id, status: "OPEN", date: { gte: today } },
      include: { stops: { where: { clientId: client.id } } },
    });
    if (tournees.length > 0 && tournees.every((t) => t.stops.length === 0)) {
      // The driver may sell from another day's client list: the client is on
      // the list if he is a stop of that picked tour.
      const listed = input.listTourneeId
        ? await prisma.tourneeStop.findFirst({
            where: { tourneeId: input.listTourneeId, clientId: client.id, tournee: { companyId, locationId: location.id } },
            select: { id: true },
          })
        : null;
      if (!listed) offList = true;
    }
  }

  const { priced: priced0, tierId } = await priceLines(companyId, client?.tierId ?? null, input.tierId ?? null, input.lines, settings.remiseEnabled, settings.pieceSalesEnabled);
  // 3pack: gifts are added server-side (sync ops keep the phone's capped gifts).
  const priced = await applyThreePack(companyId, settings, priced0, { fromSync: !!opts?.opId && !opts.live });
  const linesTotal = priced.reduce((s, l) => s + l.lineTotal, 0);
  const total = ticketMoney(Math.max(0, linesTotal - (input.remise ?? 0)));
  if ((input.remise ?? 0) > 0 && !settings.remiseEnabled) throw Object.assign(new Error("remise_disabled"), { status: 400 });
  const paid = ticketPaid(input.paid, actor?.role === "Livreur" && channel === "VAN" ? 0 : total, total, channel === "POS");
  const due = ticketMoney(total - paid);

  const date = opts?.occurredAt ?? new Date();
  const season = await ensureSeasonFor(companyId, date);
  // Silent sale-site check (admin eyes only): phone fix vs the client's
  // registered position. Out-of-range/missing → all null, never a failure.
  const { computeSaleDistM } = await import("./site-check");
  const { haversineM } = await import("@/lib/geo-math");
  const inRange = (v: unknown, lim: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= lim ? v : null;
  const fixLat = inRange(input.saleLat, 90);
  const fixLng = inRange(input.saleLng, 180);
  const siteCheck = {
    saleLat: fixLat,
    saleLng: fixLng,
    saleDistM:
      fixLat == null || fixLng == null
        ? null
        : computeSaleDistM(fixLat, fixLng, client?.gpsLat ?? null, client?.gpsLng ?? null, haversineM),
  };
  return prisma.$transaction(async (tx) => {
    await lockStockProducts(tx, companyId, priced.map((line) => line.productId));
    const number = await nextDocNumber(tx, companyId, "sale_ticket", date.getFullYear(), SERIES.TICKET);
    if (due > 0 && client) {
      await tx.$executeRaw`UPDATE "customers" SET "balance" = "balance" WHERE "id" = ${client.id}`;
    }
    await checkCredit(companyId, client?.id ?? null, due, settings, tx);

    const costs: number[] = [];
    for (const l of priced) {
      try {
        const consumed = await consumeStock(tx, { companyId, locationId: location.id, productId: l.productId, qty: l.baseQty, fefo: settings.expiryEnabled, useVanStock: location.kind === "VAN" });
        costs.push(weightedCost(consumed));
      } catch (e) {
        if ((e as Error).message === "insufficient_stock" && !(e as { reserved?: number }).reserved && settings.oversellAllowed && location.kind === "VAN") {
          const avail = (e as Error & { available?: number }).available ?? 0;
          if (avail > 1e-9) {
            const consumed = await consumeStock(tx, { companyId, locationId: location.id, productId: l.productId, qty: avail, fefo: settings.expiryEnabled, useVanStock: location.kind === "VAN" });
            costs.push(weightedCost(consumed));
          } else {
            costs.push(0);
          }
          const p = await tx.product.findUniqueOrThrow({ where: { id: l.productId } });
          await addStock(tx, { companyId, locationId: location.id, productId: l.productId, qty: -(l.baseQty - avail), unitCost: Number(p.costPrice) });
        } else {
          throw e;
        }
      }
      await tx.product.update({ where: { id: l.productId }, data: { stockQty: { decrement: l.baseQty } } });
    }

    let library = readLibrary(settings.ticketPublished);
    const edition = opts?.receiptEdition;
    if (edition != null && edition !== library.edition) {
      const publication = edition > 0 ? await tx.ticketPublication.findUnique({
        where:{companyId_revision:{companyId,revision:edition}},select:{library:true}
      }) : null;
      if (edition === 0 || publication) library = readLibrary(publication?.library);
    }
    const receiptDesign = issuedReceipt(library, channel, due, opts?.receiptLogo ?? settings.ticketLogo, settings.ticketLang);
    const atSale = client ? await tx.customer.findFirst({ where:{id:client.id,companyId}, select:{ balance:true } }) : null;
    const ticket = await tx.sale.create({
      data: {
        companyId,
        receiptOldDebt: atSale?.balance,
        receiptDesign,
        seasonId: season.id,
        kind: "TICKET",
        status: "DELIVERED",
        channel,
        number,
        clientId: client?.id ?? null,
        locationId: location.id,
        tierId,
        tourneeId: input.tourneeId ?? null,
        createdById: userId,
        opId: opts?.opId ?? null,
        remise: input.remise ?? 0,
        total,
        paid,
        offList,
        qrScanned: input.qrScanned ?? false,
        notes: input.notes ?? null,
        date,
        ...siteCheck,
        lines: {
          create: priced.map((l, i) => ({
            productId: l.productId,
            unitId: l.unitId,
            qty: l.qty,
            baseQty: l.baseQty,
            unitPrice: l.unitPrice,
            remise: l.remise,
            lineTotal: l.lineTotal,
            isBonus: !!l.isBonus,
            bonusRuleId: l.bonusRuleId ?? null,
            unitCost: costs[i] ?? 0,
          })),
        },
      },
      include: { lines: { include: { product: true } }, client: { include: { tier: true } }, location: true },
    });

    if (due > 0 && client) {
      await tx.customer.update({ where: { id: client.id }, data: { balance: { increment: due } } });
    }
    // Tournée progress: mark the stop visited + sold.
    if (input.tourneeId && client) {
      const stop = await tx.tourneeStop.findUnique({
        where: { tourneeId_clientId: { tourneeId: input.tourneeId, clientId: client.id } },
      });
      if (stop) {
        await tx.tourneeStop.update({
          where: { id: stop.id },
          data: { visited: true, sold: true, total: { increment: total } },
        });
      }
    }
    if (actor && actor.role !== "Admin" && channel === "VAN") {
      await notifySale(tx, ticket, "sale", userId, { offList });
    }
    return ticket;
  });
}

/// Edit a posted TICKET in place (facture edit): reverse its postings, then
/// re-apply the new lines — same number, same date, same season. Guards:
/// no live children, no client returns, same client (changing the client is
/// cancel + recreate). Location may change (reversal uses the old one).
export async function updateTicket(
  companyId: string,
  saleId: string,
  input: TicketInput,
  staffUserId?: string,
  actorId = staffUserId,
) {
  const settings = await getOrCreateSettings(companyId);
  const sale = await prisma.sale.findFirst({
    where: { id: saleId, companyId, kind: "TICKET" },
    include: { lines: true, location: { select: { kind: true, userId: true } } },
  });
  if (!sale) throw Object.assign(new Error("not_found"), { status: 404 });
  if (staffUserId) {
    checkDriverTicket(sale, staffUserId);
    if (input.locationId !== sale.locationId) throw Object.assign(new Error("forbidden"), { status: 403 });
  }
  if (sale.status !== "DELIVERED") throw Object.assign(new Error("bad_status"), { status: 400 });
  const liveChildren = await prisma.sale.count({
    where: { companyId, sourceId: sale.id, status: { not: "CANCELLED" } },
  });
  if (liveChildren > 0) throw Object.assign(new Error("has_children"), { status: 400 });
  const returnCount = await prisma.clientReturn.count({ where: { companyId, saleId: sale.id } });
  if (returnCount > 0) throw Object.assign(new Error("has_returns"), { status: 400 });
  if ((input.clientId ?? null) !== sale.clientId) {
    throw Object.assign(new Error("client_change_forbidden"), { status: 400 });
  }

  const location = await prisma.store.findFirst({ where: { id: input.locationId, companyId } });
  if (!location) throw Object.assign(new Error("bad_location"), { status: 400 });
  const client = sale.clientId
    ? await prisma.customer.findFirst({ where: { id: sale.clientId, companyId } })
    : null;
  if (sale.clientId && (!client || !client.isActive)) throw Object.assign(new Error("bad_client"), { status: 400 });

  const { priced: priced0, tierId } = await priceLines(companyId, client?.tierId ?? null, input.tierId ?? null, input.lines, settings.remiseEnabled, settings.pieceSalesEnabled);
  const priced = await applyThreePack(companyId, settings, priced0, { fromSync: false });
  const linesTotal = priced.reduce((s, l) => s + l.lineTotal, 0);
  const total = ticketMoney(Math.max(0, linesTotal - (input.remise ?? 0)));
  if ((input.remise ?? 0) > 0 && !settings.remiseEnabled) throw Object.assign(new Error("remise_disabled"), { status: 400 });
  const paid = ticketPaid(input.paid, staffUserId ? 0 : total, total);
  const due = ticketMoney(total - paid);

  return prisma.$transaction(async (tx) => {
    if (!await lockSaleForStatus(tx, companyId, sale.id, "DELIVERED")) {
      throw Object.assign(new Error("bad_status"), { status: 409 });
    }
    const current = await tx.sale.findUniqueOrThrow({
      where: { id: sale.id },
      include: { location: { select: { kind: true, userId: true } } },
    });
    if (staffUserId) checkDriverTicket(current, staffUserId);
    if (+current.updatedAt !== +sale.updatedAt) throw Object.assign(new Error("order_changed"), { status: 409 });
    await lockStockProducts(tx, companyId, [...sale.lines, ...priced].map((line) => line.productId));
    const oldDue = ticketMoney(Number(sale.total) - Number(sale.paid));
    if (!sale.sameDayPaymentPending && sale.clientId && oldDue > 0) {
      await assertSaleDebtCanChange(tx, { ...sale, clientId: sale.clientId }, due);
    }
    // 1. Reverse old postings (mirror cancelSale, without cancelling).
    if (sale.locationId) {
      for (const l of sale.lines) {
        await addStock(tx, {
          companyId,
          locationId: sale.locationId,
          productId: l.productId,
          qty: Number(l.baseQty),
          unitCost: Number(l.unitCost),
        });
        await tx.product.update({ where: { id: l.productId }, data: { stockQty: { increment: Number(l.baseQty) } } });
      }
    }
    if (!sale.sameDayPaymentPending && oldDue > 1e-9 && sale.clientId) {
      await tx.customer.update({ where: { id: sale.clientId }, data: { balance: { decrement: oldDue } } });
    }
    await tx.saleLine.deleteMany({ where: { saleId: sale.id } });
    // Tournée stop total: take the old ticket back out (re-added below).
    if (sale.tourneeId && sale.clientId) {
      const stop = await tx.tourneeStop.findUnique({
        where: { tourneeId_clientId: { tourneeId: sale.tourneeId, clientId: sale.clientId } },
      });
      if (stop) {
        await tx.tourneeStop.update({
          where: { id: stop.id },
          data: { total: { decrement: Number(sale.total) } },
        });
      }
    }

    // A credit edit is checked after the original debt has been reversed.
    if (due > 0 && oldDue <= 1e-9 && client) {
      await tx.$executeRaw`UPDATE "customers" SET "balance" = "balance" WHERE "id" = ${client.id}`;
    }
    await checkCredit(companyId, client?.id ?? null, due, settings, tx, sale.id);

    // 3. Apply new lines (mirror createTicket consume loop, VAN oversell incl.).
    const costs: number[] = [];
    for (const l of priced) {
      try {
        const consumed = await consumeStock(tx, { companyId, locationId: location.id, productId: l.productId, qty: l.baseQty, fefo: settings.expiryEnabled, useVanStock: location.kind === "VAN" });
        costs.push(weightedCost(consumed));
      } catch (e) {
        if ((e as Error).message === "insufficient_stock" && !(e as { reserved?: number }).reserved && settings.oversellAllowed && location.kind === "VAN") {
          const avail = (e as Error & { available?: number }).available ?? 0;
          if (avail > 1e-9) {
            const consumed = await consumeStock(tx, { companyId, locationId: location.id, productId: l.productId, qty: avail, fefo: settings.expiryEnabled, useVanStock: location.kind === "VAN" });
            costs.push(weightedCost(consumed));
          } else {
            costs.push(0);
          }
          const p = await tx.product.findUniqueOrThrow({ where: { id: l.productId } });
          await addStock(tx, { companyId, locationId: location.id, productId: l.productId, qty: -(l.baseQty - avail), unitCost: Number(p.costPrice) });
        } else {
          throw e;
        }
      }
      await tx.product.update({ where: { id: l.productId }, data: { stockQty: { decrement: l.baseQty } } });
    }

    const updated = await tx.sale.update({
      where: { id: sale.id },
      data: {
        locationId: location.id,
        tierId,
        remise: input.remise ?? 0,
        total,
        paid,
        notes: input.notes ?? null,
        lines: {
          create: priced.map((l, i) => ({
            productId: l.productId,
            unitId: l.unitId,
            qty: l.qty,
            baseQty: l.baseQty,
            unitPrice: l.unitPrice,
            remise: l.remise,
            lineTotal: l.lineTotal,
            isBonus: !!l.isBonus,
            bonusRuleId: l.bonusRuleId ?? null,
            unitCost: costs[i] ?? 0,
          })),
        },
      },
      include: { lines: { include: { product: true } }, client: { include: { tier: true } }, location: true },
    });

    if (!sale.sameDayPaymentPending && due > 0 && client) {
      await tx.customer.update({ where: { id: client.id }, data: { balance: { increment: due } } });
    }
    if (sale.tourneeId && client) {
      const stop = await tx.tourneeStop.findUnique({
        where: { tourneeId_clientId: { tourneeId: sale.tourneeId, clientId: client.id } },
      });
      if (stop) {
        await tx.tourneeStop.update({
          where: { id: stop.id },
          data: { total: { increment: total } },
        });
      }
    }
    if (actorId) await notifySale(tx, updated, "edited", actorId, { previousTotal: Number(sale.total) });
    return updated;
  });
}

/// Invoice a delivery (no stock move).
export async function createInvoice(companyId: string, deliveryId: string) {
  const delivery = await prisma.sale.findFirst({
    where: { id: deliveryId, companyId, kind: "DELIVERY" },
    include: { lines: true },
  });
  if (!delivery) throw Object.assign(new Error("not_found"), { status: 404 });
  if (delivery.status !== "DELIVERED") throw Object.assign(new Error("bad_status"), { status: 400 });
  const existing = await prisma.sale.findFirst({ where: { sourceId: delivery.id, kind: "INVOICE" } });
  if (existing) throw Object.assign(new Error("already_invoiced"), { status: 400 });

  const date = new Date();
  const season = await ensureSeasonFor(companyId, date);
  return prisma.$transaction(async (tx) => {
    if (!await lockSaleForStatus(tx, companyId, deliveryId, "DELIVERED")) throw Object.assign(new Error("bad_status"), { status: 409 });
    const current = await tx.sale.findUniqueOrThrow({ where: { id: deliveryId }, select: { updatedAt: true } });
    if (+current.updatedAt !== +delivery.updatedAt) throw Object.assign(new Error("order_changed"), { status: 409 });
    const number = await nextDocNumber(tx, companyId, "sale_invoice", date.getFullYear(), SERIES.INVOICE);
    const invoice = await tx.sale.create({
      data: {
        companyId,
        seasonId: season.id,
        kind: "INVOICE",
        status: "INVOICED",
        channel: delivery.channel,
        number,
        clientId: delivery.clientId,
        locationId: delivery.locationId,
        tierId: delivery.tierId,
        sourceId: delivery.id,
        createdById: delivery.createdById,
        deliveredById: delivery.deliveredById,
        salesVanId: delivery.salesVanId,
        remise: delivery.remise,
        total: delivery.total,
        paid: delivery.paid,
        notes: delivery.notes,
        date,
        lines: {
          create: delivery.lines.map((l) => ({
            productId: l.productId,
            unitId: l.unitId,
            qty: l.qty,
            baseQty: l.baseQty,
            unitPrice: l.unitPrice,
            remise: l.remise,
            lineTotal: l.lineTotal,
            isBonus: !!l.isBonus,
            bonusRuleId: l.bonusRuleId ?? null,
            unitCost: l.unitCost,
          })),
        },
      },
      include: { lines: { include: { product: true } }, client: true },
    });
    await tx.sale.update({ where: { id: delivery.id }, data: { status: "INVOICED" } });
    return invoice;
  });
}

async function reverseDelivery(
  tx: Prisma.TransactionClient, sale: Prisma.SaleGetPayload<{ include: { lines: true } }>, debtTrackingEnabled: boolean,
) {
  if (!sale.locationId) return;
  await lockStockProducts(tx, sale.companyId, sale.lines.map((line) => line.productId));
  const due = ticketMoney(Number(sale.total) - Number(sale.paid));
  const reversesDebt = !sale.sameDayPaymentPending && due > 0 && (sale.kind === "TICKET" || debtTrackingEnabled);
  if (reversesDebt && sale.clientId) await assertSaleDebtCanChange(tx, { ...sale, clientId: sale.clientId }, 0);
  for (const line of sale.lines) {
    await addStock(tx, {
      companyId: sale.companyId, locationId: sale.locationId, productId: line.productId,
      qty: Number(line.baseQty), unitCost: Number(line.unitCost),
    });
    await tx.product.update({ where: { id: line.productId }, data: { stockQty: { increment: Number(line.baseQty) } } });
  }
  if (reversesDebt && sale.clientId) {
    await tx.customer.update({ where: { id: sale.clientId }, data: { balance: { decrement: due } } });
  }
}

/// Cancel an open order's reservation or reverse a posted sale.
export async function cancelSale(companyId: string, saleId: string, action: OrderAction = {}) {
  const settings = await getOrCreateSettings(companyId);
  const target = await prisma.sale.findFirst({ where: { id: saleId, companyId }, select: { status: true, updatedAt: true } });
  if (!target) throw Object.assign(new Error("not_found"), { status: 404 });

  return prisma.$transaction(async (tx) => {
    const locked = await lockSaleForStatus(tx, companyId, saleId, target.status);
    const sale = await tx.sale.findFirst({ where: { id: saleId, companyId }, include: { lines: true, location: true } });
    if (!sale) throw Object.assign(new Error("not_found"), { status: 404 });
    if (sale.kind === "ORDER") {
      checkOrderAction(sale, sale.status === "CANCELLED" ? { staffUserId: action.staffUserId } : action);
      if (sale.status === "DRAFT" && action.staffUserId && !isStaffOrderDraft(sale, action.staffUserId, sale.location)) {
        throw Object.assign(new Error("order_draft_locked"), { status: 409 });
      }
      if (sale.status !== "CANCELLED" && (!locked || (sale.status !== "DRAFT" && sale.status !== "CONFIRMED"))) {
        throw Object.assign(new Error("bad_status"), { status: 409 });
      }
    } else if (action.staffUserId) {
      checkDriverTicket(sale, action.staffUserId);
      if (sale.status !== "CANCELLED" && action.before && sale.updatedAt > action.before) {
        throw Object.assign(new Error("order_changed"), { status: 409 });
      }
    }
    if (sale.status === "CANCELLED") return { ok: true };
    if (!locked || sale.status === "INVOICED") throw Object.assign(new Error("bad_status"), { status: 409 });
    if (Number(sale.updatedAt) !== Number(target.updatedAt)) throw Object.assign(new Error("order_changed"), { status: 409 });
    if ((sale.kind === "DELIVERY" || sale.kind === "TICKET") && sale.status === "DELIVERED") {
      await reverseDelivery(tx, sale, settings.debtTrackingEnabled);
    }
    const cancelled = await tx.sale.update({ where: { id: sale.id }, data: { status: "CANCELLED" } });
    if (action.actorId || action.staffUserId) await notifySale(tx, cancelled, "cancelled", action.actorId ?? action.staffUserId);
    return { ok: true };
  });
}

/// Reopen a DELIVERED order back to "still to be delivered" (CONFIRMED):
/// cancels its delivered children (stock back, debt reversed — same reversal
/// as cancelSale) and reverts the order itself. The livreur toggles an order
/// this way when a delivery must be redone.
export async function reopenOrder(companyId: string, saleId: string, action: OrderAction = {}) {
  const settings = await getOrCreateSettings(companyId);
  return prisma.$transaction(async (tx) => {
    const locked = await lockSaleForStatus(tx, companyId, saleId, "DELIVERED");
    const order = await tx.sale.findFirst({ where: { id: saleId, companyId, kind: "ORDER" }, include: { lines: true, location: true } });
    if (!order) throw Object.assign(new Error("not_found"), { status: 404 });
    checkOrderAction(order, action);
    if (!locked) throw Object.assign(new Error("bad_status"), { status: 409 });
    const deliveredChildren = await tx.sale.findMany({
      where: { companyId, kind: "DELIVERY", sourceId: saleId, status: { not: "CANCELLED" } },
      select: { id: true }, orderBy: { id: "asc" },
    });
    for (const child of deliveredChildren) {
      if (!await lockSaleForStatus(tx, companyId, child.id, "DELIVERED")) throw Object.assign(new Error("bad_status"), { status: 409 });
    }
    const deliveries = await tx.sale.findMany({ where: { id: { in: deliveredChildren.map((child) => child.id) } }, include: { lines: true } });
    await lockStockProducts(tx, companyId, [...order.lines, ...deliveries.flatMap((delivery) => delivery.lines)].map((line) => line.productId));
    for (const del of deliveries) {
      await reverseDelivery(tx, del, settings.debtTrackingEnabled);
      await tx.sale.update({ where: { id: del.id }, data: { status: "CANCELLED" } });
    }
    if (order.location?.kind === "VAN") await assertVanOrderStock(tx, companyId, order.location.id, saleId, order.lines);
    await tx.sale.update({ where: { id: order.id }, data: { status: "CONFIRMED" } });
    return { ok: true };
  });
}

/// Undo a mistaken cancellation of a DELIVERY: re-consume the stock (FIFO,
/// same oversell rules as deliverOrder), re-book the debt, back to DELIVERED.
/// Only CANCELLED deliveries qualify — tickets/orders stay cancelled, and
/// the original number/date are kept (no new document).
export async function uncancelDelivery(companyId: string, saleId: string) {
  const settings = await getOrCreateSettings(companyId);
  const sale = await prisma.sale.findFirst({
    where: { id: saleId, companyId },
    include: { lines: true },
  });
  if (!sale) throw Object.assign(new Error("not_found"), { status: 404 });
  if (sale.kind !== "DELIVERY" || sale.status !== "CANCELLED") throw Object.assign(new Error("bad_status"), { status: 400 });
  if (!sale.locationId) throw Object.assign(new Error("bad_location"), { status: 400 });
  const location = await prisma.store.findFirst({ where: { id: sale.locationId, companyId } });
  if (!location) throw Object.assign(new Error("bad_location"), { status: 400 });
  const due = Number(sale.total) - Number(sale.paid);
  await checkCredit(companyId, sale.clientId, due, settings);
  return prisma.$transaction(async (tx) => {
    if (sale.sourceId) {
      if (!await lockSaleForStatus(tx, companyId, sale.sourceId, "DELIVERED")) throw Object.assign(new Error("bad_status"), { status: 409 });
      const activeDelivery = await tx.sale.findFirst({
        where: { companyId, sourceId: sale.sourceId, kind: "DELIVERY", status: { not: "CANCELLED" } },
        select: { id: true },
      });
      if (activeDelivery) throw Object.assign(new Error("order_has_delivery"), { status: 409 });
    }
    if (!await lockSaleForStatus(tx, companyId, saleId, "CANCELLED")) throw Object.assign(new Error("bad_status"), { status: 409 });
    await lockStockProducts(tx, companyId, sale.lines.map((line) => line.productId));
    const costs: number[] = [];
    for (const l of sale.lines) {
      try {
        const consumed = await consumeStock(tx, {
          companyId,
          locationId: sale.locationId!,
          productId: l.productId,
          qty: Number(l.baseQty),
          fefo: settings.expiryEnabled,
        });
        costs.push(weightedCost(consumed));
      } catch (e) {
        if ((e as Error).message === "insufficient_stock" && !(e as { reserved?: number }).reserved && settings.oversellAllowed && location.kind === "VAN") {
          const avail = (e as Error & { available?: number }).available ?? 0;
          if (avail > 1e-9) {
            const consumed = await consumeStock(tx, { companyId, locationId: sale.locationId!, productId: l.productId, qty: avail, fefo: settings.expiryEnabled });
            costs.push(weightedCost(consumed));
          } else {
            costs.push(0);
          }
          const p = await tx.product.findUniqueOrThrow({ where: { id: l.productId } });
          await addStock(tx, { companyId, locationId: sale.locationId!, productId: l.productId, qty: -(Number(l.baseQty) - avail), unitCost: Number(p.costPrice) });
        } else {
          throw e;
        }
      }
      await tx.product.update({ where: { id: l.productId }, data: { stockQty: { decrement: Number(l.baseQty) } } });
      await tx.saleLine.update({ where: { id: l.id }, data: { unitCost: costs[costs.length - 1] ?? 0 } });
    }
    if (due > 1e-9 && sale.clientId && settings.debtTrackingEnabled) {
      await tx.customer.update({ where: { id: sale.clientId }, data: { balance: { increment: due } } });
    }
    await tx.sale.update({ where: { id: sale.id }, data: { status: "DELIVERED" } });
    return { ok: true };
  });
}

/// Move a delivered doc to another van/depot: restock the old location at
/// recorded cost, consume at the new one (oversell rules apply on vans),
/// re-snapshot line costs. Totals, paid and debt are untouched.
export async function moveSale(companyId: string, saleId: string, newLocationId: string) {
  const settings = await getOrCreateSettings(companyId);
  const sale = await prisma.sale.findFirst({ where: { id: saleId, companyId }, include: { lines: true } });
  if (!sale) throw Object.assign(new Error("not_found"), { status: 404 });
  if ((sale.kind !== "DELIVERY" && sale.kind !== "TICKET") || sale.status !== "DELIVERED" || !sale.locationId) {
    throw Object.assign(new Error("bad_status"), { status: 400 });
  }
  const target = await prisma.store.findFirst({ where: { id: newLocationId, companyId } });
  if (!target) throw Object.assign(new Error("bad_location"), { status: 400 });
  if (target.id === sale.locationId) throw Object.assign(new Error("same_location"), { status: 400 });

  return prisma.$transaction(async (tx) => {
    if (!await lockSaleForStatus(tx, companyId, saleId, "DELIVERED")) throw Object.assign(new Error("bad_status"), { status: 409 });
    const current = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, select: { updatedAt: true } });
    if (+current.updatedAt !== +sale.updatedAt) throw Object.assign(new Error("order_changed"), { status: 409 });
    await lockStockProducts(tx, companyId, sale.lines.map((line) => line.productId));
    const newCosts: number[] = [];
    for (const l of sale.lines) {
      await addStock(tx, {
        companyId,
        locationId: sale.locationId as string,
        productId: l.productId,
        qty: Number(l.baseQty),
        unitCost: Number(l.unitCost),
      });
      try {
        const consumed = await consumeStock(tx, {
          companyId,
          locationId: target.id,
          productId: l.productId,
          qty: Number(l.baseQty),
          fefo: settings.expiryEnabled,
          useVanStock: sale.kind === "TICKET" && target.kind === "VAN",
        });
        newCosts.push(weightedCost(consumed));
      } catch (e) {
        if ((e as Error).message === "insufficient_stock" && !(e as { reserved?: number }).reserved && settings.oversellAllowed && target.kind === "VAN") {
          const avail = (e as Error & { available?: number }).available ?? 0;
          if (avail > 1e-9) {
            const consumed = await consumeStock(tx, { companyId, locationId: target.id, productId: l.productId, qty: avail, fefo: settings.expiryEnabled, useVanStock: sale.kind === "TICKET" && target.kind === "VAN" });
            newCosts.push(weightedCost(consumed));
          } else {
            newCosts.push(0);
          }
          const p = await tx.product.findUniqueOrThrow({ where: { id: l.productId } });
          await addStock(tx, { companyId, locationId: target.id, productId: l.productId, qty: -(Number(l.baseQty) - avail), unitCost: Number(p.costPrice) });
        } else {
          throw e;
        }
      }
    }
    for (let i = 0; i < sale.lines.length; i++) {
      await tx.saleLine.update({ where: { id: sale.lines[i].id }, data: { unitCost: newCosts[i] ?? 0 } });
    }
    await tx.sale.update({
      where: { id: sale.id },
      data: { locationId: target.id, channel: target.kind === "VAN" ? "VAN" : "DEPOT" },
    });
    return { ok: true, locationId: target.id };
  });
}

export async function assignOrder(companyId: string, saleId: string, locationId: string, { staffUserId, orderVersion }: OrderAction = {}) {
  const target = await prisma.sale.findFirst({ where: { id: saleId, companyId, kind: "ORDER" }, select: { status: true } });
  if (!target) throw Object.assign(new Error("not_found"), { status: 404 });
  if (target.status !== "DRAFT" && target.status !== "CONFIRMED") {
    throw Object.assign(new Error("bad_status"), { status: 400 });
  }
  if (target.status === "CONFIRMED" && staffUserId) throw Object.assign(new Error("forbidden"), { status: 403 });
  return prisma.$transaction(async (tx) => {
    if (!await lockSaleForStatus(tx, companyId, saleId, target.status)) throw Object.assign(new Error("bad_status"), { status: 409 });
    const order = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { lines: true, tournee: { select: { locationId: true } } } });
    if (orderVersion && order.updatedAt.toISOString() !== orderVersion) throw Object.assign(new Error("order_changed"), { status: 409 });
    const loc = await tx.store.findFirst({ where: { id: locationId, companyId, isActive: true }, include: { user: { select: { role: true } } } });
    if (!loc) throw Object.assign(new Error("bad_location"), { status: 400 });
    if (order.status === "CONFIRMED" && loc.kind === "VAN") {
      if (loc.user?.role === "Vendeur") throw Object.assign(new Error("vendeur_no_stock"), { status: 400 });
      await assertVanOrderStock(tx, companyId, loc.id, saleId, order.lines);
    }
    return tx.sale.update({
      where: { id: saleId },
      data: {
        locationId: loc.id, channel: loc.kind === "VAN" ? "VAN" : "DEPOT",
        tourneeId: order.tournee?.locationId === loc.id ? undefined : null,
        staffDraftEditable: false,
      },
    });
  });
}

/// Client return: restock location + refund cash or credit the debt.
export async function createClientReturn(
  companyId: string,
  input: ReturnInput,
  opts?: { opId?: string | null; occurredAt?: Date | null; actorId?: string },
) {
  const settings = await getOrCreateSettings(companyId);
  void settings;
  const [client, location] = await Promise.all([
    prisma.customer.findFirst({ where: { id: input.clientId, companyId } }),
    prisma.store.findFirst({ where: { id: input.locationId, companyId } }),
  ]);
  if (!client || !location) throw Object.assign(new Error("bad_ref"), { status: 400 });
  const productIds = [...new Set(input.lines.map((l) => l.productId))];
  const products = await prisma.product.findMany({ where: { id: { in: productIds }, companyId } });
  if (products.length !== productIds.length) throw Object.assign(new Error("bad_product"), { status: 400 });

  const total = input.lines.reduce((s, l) => s + l.baseQty * l.unitPrice, 0);
  const date = opts?.occurredAt ?? new Date();
  const season = await ensureSeasonFor(companyId, date);
  return prisma.$transaction(async (tx) => {
    const number = await nextDocNumber(tx, companyId, "client_return", date.getFullYear(), "RC");
    const ret = await tx.clientReturn.create({
      data: {
        companyId,
        seasonId: season.id,
        clientId: client.id,
        saleId: input.saleId ?? null,
        locationId: location.id,
        number,
        refundType: input.refundType,
        total,
        notes: input.notes ?? null,
        date,
        opId: opts?.opId ?? null,
      },
    });
    for (const l of input.lines) {
      await tx.clientReturnLine.create({
        data: { returnId: ret.id, productId: l.productId, baseQty: l.baseQty, unitPrice: l.unitPrice, lineTotal: l.baseQty * l.unitPrice },
      });
      await addStock(tx, { companyId, locationId: location.id, productId: l.productId, qty: l.baseQty, unitCost: l.unitPrice });
      await tx.product.update({ where: { id: l.productId }, data: { stockQty: { increment: l.baseQty } } });
    }
    if (input.refundType === "DEBT_CREDIT") {
      await tx.customer.update({ where: { id: client.id }, data: { balance: { decrement: total } } });
    }
    if (opts?.actorId) {
      const actor = await tx.user.findUnique({ where: { id: opts.actorId }, select: { fullName: true } });
      await notifyAdmin(tx, companyId, "returned", ret.id, ret.date, ret.saleId ? `/sales/${ret.saleId}` : "/sales", {
        actor: actor?.fullName ?? location.name, client: client.name, total, number: ret.number, refund: ret.refundType,
        quantity: input.lines.reduce((sum, line) => sum + line.baseQty, 0),
      });
    }
    return tx.clientReturn.findUniqueOrThrow({
      where: { id: ret.id },
      include: { lines: { include: { product: true } }, client: true },
    });
  });
}

export { SERIES };
export type { ReturnInput };

/// Van ticket lifecycle: a new ticket is ON HOLD (confirmedAt null) — the
/// driver may still edit / delete it (stock + debt are already posted and get
/// reversed by those actions). Confirming makes it final: from then on only an
/// admin can edit or cancel it. Idempotent.
export async function confirmTicket(companyId: string, saleId: string, staffUserId?: string) {
  return prisma.$transaction(async (tx) => {
    const locked = await lockSaleForStatus(tx, companyId, saleId, "DELIVERED");
    const sale = await tx.sale.findFirst({
      where: { id: saleId, companyId, kind: "TICKET" },
      include: { location: { select: { kind: true, userId: true } } },
    });
    if (!sale) throw Object.assign(new Error("not_found"), { status: 404 });
    if (staffUserId) checkDriverTicket(sale, staffUserId, true);
    if (!locked) throw Object.assign(new Error("bad_status"), { status: 400 });
    if (sale.confirmedAt) return { ok: true, confirmedAt: sale.confirmedAt };
    const row = await tx.sale.update({ where: { id: sale.id }, data: { confirmedAt: new Date() }, select: { confirmedAt: true } });
    return { ok: true, confirmedAt: row.confirmedAt };
  });
}
