import type { Prisma } from "@prisma/client";
import { algiersDayKey, algiersDayRange } from "@/lib/tournees/days";
import { pickCurrentTour } from "@/lib/tournees/day-tours";

type TillDb = Pick<Prisma.TransactionClient, "store" | "tournee">;

// The authenticated collector owns the money. Keep the shift as a historical
// reference for the van-day handover, even if the phone syncs after a swap.
export async function collectorTill(db: TillDb, companyId: string, collectorId: string, at: Date) {
  const date = algiersDayRange(at);
  const shift = await db.tournee.findFirst({
    where: {
      companyId, startedById: collectorId, date, startedAt: { lte: at },
      OR: [{ finishedAt: null }, { finishedAt: { gte: at } }],
    },
    orderBy: [{ startedAt: "desc" }, { id: "asc" }],
    select: { id: true, locationId: true },
  });
  const historical = algiersDayKey(at) !== algiersDayKey(new Date());
  if (shift && historical) return { collectorId, locationId: shift.locationId, tourneeId: shift.id };

  const van = await db.store.findFirst({
    where: { companyId, userId: collectorId, kind: "VAN", isActive: true },
    select: { id: true },
  });
  if (shift && (!van || shift.locationId === van.id)) {
    return { collectorId, locationId: shift.locationId, tourneeId: shift.id };
  }
  if (!van) throw Object.assign(new Error("collector_unassigned"), { status: 409 });
  const tours = await db.tournee.findMany({
    where: { companyId, locationId: van.id, date, OR: [{ startedById: null }, { startedById: collectorId }] },
    select: { id: true, slot: true, createdAt: true, status: true, startedAt: true, finishedAt: true },
  });
  return { collectorId, locationId: van.id, tourneeId: pickCurrentTour(tours)?.id ?? null };
}

// Live collections follow the driver. Historical days, office entries and
// pre-migration receipts retain their booked till.
export async function clientPaymentScope(
  db: Pick<Prisma.TransactionClient, "store">, companyId: string, vanId: string, now: Date,
): Promise<Prisma.VersementWhereInput> {
  const today = algiersDayRange(now);
  const assignments = await db.store.findMany({
    where: { companyId, kind: "VAN", isActive: true, userId: { not: null } },
    select: { id: true, userId: true },
  });
  const driverId = assignments.find((van) => van.id === vanId)?.userId;
  const assigned = assignments.flatMap((van) => van.userId ? [van.userId] : []);
  return {
    kind: "CLIENT_PAYMENT",
    OR: [
      ...(driverId ? [{ collectorId: driverId, date: today }] : []),
      { locationId: vanId, OR: [
        { collectorId: null }, { collectorId: { notIn: assigned } },
        { date: { lt: today.gte } }, { date: { gte: today.lt } },
      ] },
    ],
  };
}
