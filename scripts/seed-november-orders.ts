/// Seed sample ORDERS (sales kind=ORDER) for November 2026.
/// Uses the real service layer (createOrder/confirmOrder/deliverOrder/cancelSale)
/// so stock, numbering (CMD-xxxx) and debt stay consistent.
/// Run: npx tsx --env-file=.env scripts/seed-november-orders.ts
import { prisma } from "../src/lib/db";
import { createOrder, confirmOrder, deliverOrder, cancelSale } from "../src/lib/sales/service";

const COMPANY = "GOLDEN WAFER GROUP";

const YEAR = Number(process.env.SEED_YEAR ?? 2026);
const MONTH = Number(process.env.SEED_MONTH ?? 11); // 1-12
const FORCE_DAY = Number(process.env.SEED_DAY ?? 0); // e.g. December run: all on day 1

type Plan = { day: number; clientCode: string; storeName: string; status: "DRAFT" | "CONFIRMED" | "DELIVERED" | "CANCELLED"; note: string };

const PLANS: Plan[] = [
  { day: 2, clientCode: "CLT-0001", storeName: "شاحنة 1", status: "CONFIRMED", note: "طلب جولة الصباح" },
  { day: 3, clientCode: "CLT-0002", storeName: "شاحنة 2", status: "DRAFT", note: "طلب هاتفي" },
  { day: 5, clientCode: "CLT-0003", storeName: "شاحنة 3", status: "CONFIRMED", note: "" },
  { day: 7, clientCode: "CLT-0004", storeName: "المخزن الرئيسي", status: "DELIVERED", note: "تسليم مستعجل" },
  { day: 9, clientCode: "CLT-0005", storeName: "شاحنة 5", status: "DRAFT", note: "" },
  { day: 11, clientCode: "CLT-0006", storeName: "شاحنة 10", status: "CONFIRMED", note: "زبون دائم" },
  { day: 13, clientCode: "CLT-0007", storeName: "شاحنة 8", status: "DELIVERED", note: "" },
  { day: 15, clientCode: "CLT-0008", storeName: "شاحنة 4", status: "CANCELLED", note: "ألغاه الزبون" },
  { day: 17, clientCode: "CLT-0009", storeName: "شاحنة 6", status: "DRAFT", note: "" },
  { day: 19, clientCode: "CLT-0010", storeName: "شاحنة 7", status: "CONFIRMED", note: "" },
  { day: 22, clientCode: "CLT-0011", storeName: "المخزن الرئيسي", status: "CONFIRMED", note: "طلب كبير" },
  { day: 25, clientCode: "CLT-0012", storeName: "شاحنة 9", status: "CANCELLED", note: "نقص في المخزون وقتها" },
];

async function main() {
  const company = await prisma.company.findFirstOrThrow({ where: { name: COMPANY } });
  const companyId = company.id;
  const admin = await prisma.user.findFirst({ where: { companyId, username: "gayethtayem@gmail.com" } });

  const customers = await prisma.customer.findMany({ where: { companyId, code: { startsWith: "CLT-" } } });
  const stores = await prisma.store.findMany({ where: { companyId } });
  const products = await prisma.product.findMany({ where: { companyId, name: { startsWith: "قوفريط" } }, select: { id: true, name: true, saleUnitId: true, salePrice: true } });

  const custByCode = new Map(customers.map((c) => [c.code, c]));
  const storeByName = new Map(stores.map((s) => [s.name, s]));
  // Van stock per store -> prefer products the van actually carries.
  const batches = await prisma.stockBatch.findMany({ where: { companyId, qty: { gt: 0 } }, select: { storeId: true, productId: true, qty: true }, orderBy: { qty: "desc" } });
  const waferIds = new Set(products.map((p) => p.id));
  const stockByStore = new Map<string, string[]>();
  for (const b of batches) {
    if (!b.storeId || !b.productId || !waferIds.has(b.productId)) continue; // wafer line only (pack-saleable)
    const arr = stockByStore.get(b.storeId) ?? [];
    if (!arr.includes(b.productId) && Number(b.qty) >= 10) arr.push(b.productId);
    stockByStore.set(b.storeId, arr);
  }
  const prodById = new Map(products.map((p) => [p.id, p]));

  let created = 0;
  for (const [i, plan] of PLANS.entries()) {
    const client = custByCode.get(plan.clientCode);
    const store = storeByName.get(plan.storeName);
    if (!client || !store) { console.log(`skip ${plan.clientCode}/${plan.storeName}: not found`); continue; }
    const pool = (stockByStore.get(store.id) ?? []).slice(0, 6);
    const fallback = products.slice(0, 6).map((p) => p.id);
    const pick = (pool.length >= 2 ? pool : fallback).slice(0, 3);
    // Colisage-only pricing: sell whole packs (saleUnitId), 1-3 packs each.
    const lines = pick.slice(0, 2 + (i % 2)).map((pid, li) => ({
      productId: pid,
      unitId: prodById.get(pid)?.saleUnitId ?? null,
      qty: 1 + ((i + li) % 3),
    }));
    const day = FORCE_DAY || plan.day;
    const occurredAt = new Date(YEAR, MONTH - 1, day, 9 + (i % 10), 15);

    try {
      const order = await createOrder(companyId, {
        clientId: client.id,
        locationId: store.id,
        channel: store.kind === "VAN" ? "VAN" : "DEPOT",
        notes: plan.note || null,
        lines,
      }, { createdBy: admin?.id, occurredAt });
      console.log(`+ ${order.number} ${plan.clientCode} ${plan.storeName} total=${order.total} -> ${plan.status}`);

      if (plan.status === "CONFIRMED" || plan.status === "DELIVERED") {
        try {
          await confirmOrder(companyId, order.id);
        } catch (e) {
          console.log(`  confirm failed (${(e as Error).message}), leaving DRAFT`);
          created++;
          continue;
        }
      }
      if (plan.status === "DELIVERED") {
        try {
          await deliverOrder(companyId, order.id, store.id, 0, { at: new Date(occurredAt.getTime() + 2 * 3600e3) });
          console.log(`  delivered`);
        } catch (e) {
          console.log(`  deliver failed (${(e as Error).message}), leaving CONFIRMED`);
        }
      }
      if (plan.status === "CANCELLED") {
        await cancelSale(companyId, order.id);
        console.log(`  cancelled`);
      }
      created++;
    } catch (e) {
      console.log(`FAIL ${plan.clientCode} ${plan.storeName}: ${(e as Error).message}`);
    }
  }
  // Show what each product pick looked like (debug aid)
  void prodById;
  console.log(`done: ${created}/${PLANS.length} orders`);
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
