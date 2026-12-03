import type { Prisma } from "@prisma/client";

type DayBounds = { start: Date; end: Date };

export function vanClientSectors(companyId: string, vanId: string, { start, end }: DayBounds): Prisma.SecteurWhereInput {
  return {
    companyId,
    OR: [
      { tourneePlans: { some: { companyId, locationId: vanId, isActive: true } } },
      { tournees: { some: { companyId, locationId: vanId, date: { gte: start, lte: end } } } },
    ],
  };
}

export function vanDebtors(companyId: string, vanId: string, bounds: DayBounds): Prisma.CustomerWhereInput {
  return {
    companyId,
    isActive: true,
    balance: { gt: 0 },
    secteur: vanClientSectors(companyId, vanId, bounds),
  };
}
