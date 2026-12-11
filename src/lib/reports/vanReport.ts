import { BUSINESS_TZ } from "@/lib/format";
import { colisOf } from "@/lib/threepack/match";

export const reportDay = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/// Pure van-report aggregation (admin "sales by van"): tested here, served
/// by /api/reports?report=van-detail. All money in sale currency units.

export type VanSaleRow = { total: unknown; paid: unknown };
export type VanLineRow = {
  productId: string;
  baseQty: unknown;
  lineTotal: unknown;
  unitCost: unknown;
  product: {
    name: string;
    reference: string | null;
    baseUnitId?: string | null;
    conversions?: { unitId: string; factor: unknown }[];
  } | null;
};
export type VanExpenseRow = { amount: unknown };
export type VanTourneeRow = { startedAt: unknown; finishedAt: unknown };

export type VanProductStat = {
  name: string;
  ref: string;
  qty: number;
  cartonQty: number | null;
  revenue: number;
  profit: number;
};

export type VanReport = {
  sales: number;
  total: number;
  paid: number;
  due: number;
  profit: number;
  expenses: number;
  cost: number;
  hours: number;
  days: number;
  products: VanProductStat[];
  top: VanProductStat | null;
};

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export function aggregateVanReport(args: {
  sales: VanSaleRow[];
  lines: VanLineRow[];
  expenses: VanExpenseRow[];
  tournees: VanTourneeRow[];
}): VanReport {
  const { sales, lines, expenses, tournees } = args;
  let total = 0;
  let paid = 0;
  for (const s of sales) {
    total += num(s.total);
    paid += num(s.paid);
  }
  const byProduct = new Map<string, Omit<VanProductStat, "cartonQty"> & { cartonFactor: number | null }>();
  let cost = 0;
  for (const l of lines) {
    const qty = num(l.baseQty);
    const revenue = num(l.lineTotal);
    const cogs = qty * num(l.unitCost);
    const p = revenue - cogs;
    cost += cogs;
    const prev = byProduct.get(l.productId) ?? {
      name: l.product?.name ?? "",
      ref: l.product?.reference ?? "",
      cartonFactor: colisOf({
        baseUnitId: l.product?.baseUnitId ?? null,
        conversions: (l.product?.conversions ?? []).map(({ unitId, factor }) => ({ unitId, factor: num(factor) })),
      })?.factor ?? null,
      qty: 0,
      revenue: 0,
      profit: 0,
    };
    prev.qty += qty;
    prev.revenue += revenue;
    prev.profit += p;
    // Keep the freshest known name.
    if (l.product?.name) prev.name = l.product.name;
    byProduct.set(l.productId, prev);
  }
  let expenseTotal = 0;
  for (const e of expenses) expenseTotal += num(e.amount);
  const days = new Set<string>();
  let hours = 0;
  for (const t of tournees) {
    try {
      const s = new Date(String(t.startedAt)).getTime();
      const f = new Date(String(t.finishedAt)).getTime();
      if (Number.isFinite(s)) days.add(reportDay.format(s));
      if (Number.isFinite(f)) days.add(reportDay.format(f));
      if (Number.isFinite(s) && Number.isFinite(f) && f > s) hours += (f - s) / 3600000;
    } catch {
      /* ignore malformed stamps */
    }
  }
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const products = [...byProduct.values()].sort((a, b) => b.revenue - a.revenue)
    .map(({ cartonFactor, qty, revenue, profit, ...product }) => ({
      ...product,
      qty: round2(qty),
      cartonQty: cartonFactor === null ? null : qty / cartonFactor,
      revenue: round2(revenue),
      profit: round2(profit),
    }));
  return {
    sales: sales.length,
    total: round2(total),
    paid: round2(paid),
    due: round2(total - paid),
    profit: round2(total - cost),
    cost: round2(cost),
    expenses: round2(expenseTotal),
    hours: Math.round(hours * 10) / 10,
    days: days.size,
    products,
    top: products[0] ?? null,
  };
}

export type ReportVan = {
  id: string;
  name: string;
  matricule: string | null;
  isActive: boolean;
  user: { fullName: string } | null;
};

export type FleetVan = ReportVan & { sales: number; total: number; paid: number; expenses: number };

export type VanDetail = VanReport & {
  van: ReportVan;
  trend: { day: string; revenue: number; profit: number }[];
  clients: { id: string; name: string; sales: number; total: number; paid: number; profit: number }[];
  transactions: { id: string; number: string; date: string; total: number; paid: number; profit: number; client: string | null }[];
  expenseRows: { id: string; label: string; amount: number; date: string; type: string | null }[];
  routes: {
    id: string; date: string; status: "OPEN" | "CLOSED"; autoClosed: boolean;
    startedAt: string | null; finishedAt: string | null; secteur: string | null;
    planned: number; visited: number; sold: number; skipped: number;
  }[];
};
