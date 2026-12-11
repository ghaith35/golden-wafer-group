import { adminWebPushConfig } from "./web-push-config";
import type { Prisma } from "@prisma/client";
import { algiersDayKey } from "@/lib/tournees/days";
import { resolveNotificationKind } from "./kinds";

type Db = Prisma.TransactionClient;
type Value = string | number | boolean | null;

export async function notifyAdmin(
  db: Db, companyId: string, kind: string, id: string, occurredAt: Date, href: string, details: Record<string, Value>,
) {
  const key = [kind, id].join(":");
  const resolvedKind = resolveNotificationKind(kind, details);
  const mute = await db.adminNotificationMute.findUnique({
    where: { companyId_role_kind: { companyId, role: "Admin", kind: resolvedKind } },
    select: { kind: true },
  });
  const notification = await db.adminNotification.upsert({
    where: { companyId_key: { companyId, key } },
    create: { companyId, key, kind: resolvedKind, details, href, occurredAt, suppressed: Boolean(mute) },
    update: {},
    select: { suppressed: true },
  });
  if (mute || notification.suppressed) return;

  const firebase = Boolean(process.env.FCM_PROJECT_ID);
  const web = Boolean(adminWebPushConfig());
  if (firebase || web) {
    const devices = await db.adminPushDevice.findMany({
      where: {
        companyId,
        user: { isActive: true, role: "Admin" },
        OR: [
          ...(firebase ? [{ webP256dh: null }] : []),
          ...(web ? [{ webP256dh: { not: null }, webAuth: { not: null } }] : []),
        ],
      },
      select: { token: true },
    });
    for (const { token } of devices) {
      await db.adminPushDelivery.upsert({
        where: { token_companyId_key: { token, companyId, key } },
        create: { token, companyId, key },
        update: {},
      });
    }
  }
}

export async function notifySale(
  db: Db,
  sale: { companyId: string; id: string; number: string; date: Date; updatedAt: Date; clientId: string | null;
    createdById: string | null; tourneeId: string | null; channel: string; total: unknown; paid: unknown },
  kind: "sale" | "order" | "delivered" | "edited" | "cancelled",
  actorId = sale.createdById,
  extras: Record<string, Value> = {},
  href = `/sales/${sale.id}`,
) {
  if (sale.channel !== "VAN" || !actorId) return;
  const [actor, client, tour] = await Promise.all([
    db.user.findFirst({ where: { id: actorId, companyId: sale.companyId }, select: { fullName: true, role: true } }),
    sale.clientId ? db.customer.findUnique({ where: { id: sale.clientId }, select: { name: true, secteur: { select: { name: true } } } }) : null,
    sale.tourneeId ? db.tournee.findUnique({ where: { id: sale.tourneeId }, select: { date: true, secteur: { select: { name: true } } } }) : null,
  ]);
  if (!actor || (["sale", "order"].includes(kind) && actor.role === "Admin")) return;
  const changed = kind === "edited" || kind === "cancelled";
  const total = Number(sale.total);
  const paid = Number(sale.paid);
  await notifyAdmin(db, sale.companyId, kind, changed ? [sale.id, sale.updatedAt.toISOString()].join(":") : sale.id,
    changed ? sale.updatedAt : sale.date, href, {
      actor: actor.fullName, client: client?.name ?? "—", sector: tour?.secteur?.name ?? client?.secteur?.name ?? "—",
      day: algiersDayKey(tour?.date ?? sale.date), number: sale.number, total, paid, due: Math.max(0, Math.round((total - paid) * 100) / 100), ...extras,
    });
}

export async function notifyTour(
  db: Db, companyId: string, id: string, kind: string, date: Date, actorId?: string, clientId?: string,
) {
  const tour = await db.tournee.findFirst({
    where: { id, companyId },
    select: {
      date: true, secteur: { select: { name: true } }, location: { select: { user: { select: { fullName: true } } } },
      stops: { select: { visited: true, skipped: true } },
      sales: { where: { kind: { in: ["TICKET", "DELIVERY"] }, status: { in: ["DELIVERED", "INVOICED"] } }, select: { total: true, paid: true } },
    },
  });
  if (!tour) return;
  const [actor, client, payments] = await Promise.all([
    actorId ? db.user.findUnique({ where: { id: actorId }, select: { fullName: true } }) : null,
    clientId ? db.customer.findUnique({ where: { id: clientId }, select: { name: true } }) : null,
    db.versement.findMany({ where: { companyId, tourneeId: id, kind: "CLIENT_PAYMENT" }, select: { amount: true } }),
  ]);
  const visited = tour.stops.filter((stop) => stop.visited).length;
  const remaining = tour.stops.filter((stop) => !stop.visited && !stop.skipped).length;
  const eventId = clientId ? [id, clientId, date.toISOString()].join(":") : id;
  await notifyAdmin(db, companyId, kind, eventId, date, `/tournees/${id}${clientId ? `#client-${clientId}` : ""}`, {
    actor: actor?.fullName ?? tour.location.user?.fullName ?? "—", client: client?.name ?? "—",
    day: algiersDayKey(tour.date), sector: tour.secteur?.name ?? "—",
    planned: tour.stops.length, visited, remaining, sales: tour.sales.length,
    total: tour.sales.reduce((sum, sale) => sum + Number(sale.total), 0),
    paid: tour.sales.reduce((sum, sale) => sum + Number(sale.paid), 0),
    collected: payments.reduce((sum, row) => sum + Number(row.amount), 0),
  });
}

export async function notifyPayment(
  db: Db, companyId: string, paymentId: string, actorId: string, clientId: string, amount: number, date: Date, tourneeId?: string,
) {
  const [actor, client, tour] = await Promise.all([
    db.user.findUnique({ where: { id: actorId }, select: { fullName: true } }),
    db.customer.findUniqueOrThrow({ where: { id: clientId }, select: { name: true, balance: true, secteur: { select: { name: true } } } }),
    tourneeId ? db.tournee.findUnique({ where: { id: tourneeId }, select: { date: true, secteur: { select: { name: true } } } }) : null,
  ]);
  const balance = Number(client.balance);
  await notifyAdmin(db, companyId, balance === 0 ? "debtCleared" : "debtPaid", paymentId, date, `/clients/${clientId}`, {
    actor: actor?.fullName ?? "—", client: client.name, total: amount, balance,
    day: algiersDayKey(tour?.date ?? date), sector: tour?.secteur?.name ?? client.secteur?.name ?? "—",
  });
}

export async function notifyVisit(
  db: Db, companyId: string, kind: string, id: string, actorId: string, clientId: string, date: Date, reason?: string | null,
) {
  const [actor, client] = await Promise.all([
    db.user.findUnique({ where: { id: actorId }, select: { fullName: true } }),
    db.customer.findUnique({ where: { id: clientId }, select: { name: true, secteur: { select: { name: true } } } }),
  ]);
  await notifyAdmin(db, companyId, kind, id, date, "/closed", {
    actor: actor?.fullName ?? "—", client: client?.name ?? "—", day: algiersDayKey(date),
    sector: client?.secteur?.name ?? "—", reason: reason ?? "—",
  });
}

export async function notifyDepotMinimum(
  db: Db, companyId: string, storeId: string, productId: string, removed: number,
) {
  const depot = await db.store.findFirst({ where: { id: storeId, companyId, kind: "DEPOT" }, select: { name: true } });
  if (!depot) return;
  const product = await db.product.findFirst({ where: { id: productId, companyId }, select: { name: true, minStock: true } });
  const minimum = Number(product?.minStock ?? 0);
  if (!product || minimum <= 0) return;
  const stock = await db.stockBatch.aggregate({
    where: { companyId, storeId, productId, transferId: null },
    _sum: { qty: true },
  });
  const quantity = Number(stock._sum.qty ?? 0);
  if (quantity > minimum || quantity + removed <= minimum) return;
  const eventTime = new Date();
  await notifyAdmin(db, companyId, "lowStock", [storeId, productId, eventTime.toISOString()].join(":"), eventTime,
    "/inventory", { product: product.name, depot: depot.name, minimum, quantity });
}
