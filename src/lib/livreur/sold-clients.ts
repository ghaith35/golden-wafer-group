import { prisma } from "@/lib/db";
import { salesVanFilter } from "@/lib/sales/attribution";
import { algiersDayRange } from "@/lib/tournees/days";

export async function soldClientIds(companyId: string, vanId: string, date: Date) {
  const sales = await prisma.sale.findMany({
    where: {
      companyId, ...salesVanFilter([vanId]), date: algiersDayRange(date),
      kind: { in: ["TICKET", "DELIVERY"] }, status: { in: ["DELIVERED", "INVOICED"] },
      clientId: { not: null },
    },
    select: { clientId: true },
    distinct: ["clientId"],
  });
  return sales.flatMap(({ clientId }) => clientId ? [clientId] : []);
}
