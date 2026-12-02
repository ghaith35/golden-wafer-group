import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { algiersDayRange } from "./days";
import type { TourProgress } from "./progress";

type Tour = {
  id: string;
  companyId: string;
  locationId: string;
  date: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
};

export async function readTourProgress(
  tour: Tour,
  db: Prisma.TransactionClient = prisma,
  through = tour.finishedAt ?? new Date(),
): Promise<TourProgress> {
  const scope = { companyId: tour.companyId, locationId: tour.locationId };
  const [stops, documents, noSales] = await Promise.all([
    db.tourneeStop.findMany({ where: { tourneeId: tour.id }, select: { clientId: true } }),
    db.sale.findMany({
      where: {
        ...scope,
        tourneeId: tour.id,
        clientId: { not: null },
        date: { ...algiersDayRange(tour.date), lte: through },
        OR: [
          { kind: "ORDER", status: { not: "CANCELLED" } },
          { kind: { in: ["TICKET", "DELIVERY"] }, status: { in: ["DELIVERED", "INVOICED"] } },
        ],
      },
      select: { clientId: true },
      distinct: ["clientId"],
    }),
    db.closedVisit.findMany({
      where: {
        ...scope,
        noSaleReason: { not: null },
        OR: [
          { tourneeId: tour.id, occurredAt: { lte: through } },
          // Older visits have no tour ID. Only recover ones recorded during this tour.
          ...(tour.startedAt ? [{ tourneeId: null, occurredAt: { gte: tour.startedAt, lte: through } }] : []),
        ],
      },
      select: { customerId: true },
      distinct: ["customerId"],
    }),
  ]);
  return {
    tourneeId: tour.id,
    clientIds: stops.map((row) => row.clientId),
    documentClientIds: documents.flatMap((row) => row.clientId ? [row.clientId] : []),
    noSaleClientIds: noSales.map((row) => row.customerId),
  };
}
