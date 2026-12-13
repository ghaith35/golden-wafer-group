import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { clientSearchMatcher } from "./display";

export async function listClientDirectory(where: Prisma.CustomerWhereInput & { companyId: string }, query = "") {
  const customers = await prisma.customer.findMany({
    where,
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true, code: true, name: true, phone: true, balance: true, isActive: true,
      gpsLat: true, gpsLng: true, secteurId: true,
      tier: { select: { name: true } },
      secteur: { select: { name: true } },
      wilaya: { select: { code: true, nameAr: true } },
    },
  });
  return query ? customers.filter(clientSearchMatcher(query)) : customers;
}
