import type { Prisma } from "@prisma/client";

/** Match the selling van, while keeping locationId for stock, cash and fulfillment. */
export function salesVanFilter(ids: string[]): Prisma.SaleWhereInput {
  return { OR: [{ salesVanId: { in: ids } }, { salesVanId: null, locationId: { in: ids } }] };
}
