import { prisma } from "../src/lib/db";
import { deleteOrder } from "../src/lib/sales/service";

const NUMBERS = ["CMD-0218","CMD-0219","CMD-0220"];

async function m() {
  const c = await prisma.company.findFirstOrThrow({ where: { name: "GOLDEN WAFER GROUP" } });
  const rows = await prisma.sale.findMany({ where: { companyId: c.id, kind: "ORDER", number: { in: NUMBERS } }, select: { id: true, number: true } });
  for (const r of rows) {
    await deleteOrder(c.id, r.id);
    console.log("deleted", r.number);
  }
  await prisma.$disconnect();
}
m().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
