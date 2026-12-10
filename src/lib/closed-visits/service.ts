import { notifyVisit } from "@/lib/notifications/service";
import { writeFile, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { uploadsRoot } from "@/lib/uploads/store";
import { visitReasons, visitWithinRange } from "@/lib/livreur/visit-rules";
import { algiersDayRange } from "@/lib/tournees/days";

export const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/// "data:image/jpeg;base64,…" → bytes, only if it really is a JPEG (the phone
/// always re-encodes to JPEG). Anything else / oversize → null.
export function decodeJpegDataUrl(v: unknown): Buffer | null {
  if (typeof v !== "string") return null;
  const m = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=\s]+)$/.exec(v);
  if (!m) return null;
  const buf = Buffer.from(m[1], "base64");
  if (buf.length < 4 || buf.length > MAX_PHOTO_BYTES) return null;
  if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) return null;
  return buf;
}

export type ClosedVisitInput = {
  companyId: string;
  userId: string;
  vanId: string | null;
  opId: string;
  occurredAt: Date;
  clientId: string;
  note: string | null;
  lat: number | null;
  lng: number | null;
  photos: unknown;
};

/// Store the photos in persistent upload storage and record the visit.
/// Throws coded errors (status 400) the sync engine reports back to the phone.
export async function createClosedVisit(i: ClosedVisitInput): Promise<string> {
  const client = await prisma.customer.findFirst({ where: { id: i.clientId, companyId: i.companyId }, select: { id: true } });
  if (!client) throw Object.assign(new Error("bad_client"), { status: 400 });
  const raw = Array.isArray(i.photos) ? i.photos : [];
  if (raw.length < 1 || raw.length > MAX_PHOTOS) throw Object.assign(new Error("bad_photos"), { status: 400 });
  const bufs = raw.map(decodeJpegDataUrl);
  if (bufs.some((b) => !b)) throw Object.assign(new Error("bad_photos"), { status: 400 });

  const dir = join(uploadsRoot(), "closed");
  await mkdir(dir, { recursive: true });
  const saved: Array<{ file: string; url: string }> = [];
  try {
    for (const b of bufs as Buffer[]) {
      const name = `${randomBytes(12).toString("hex")}.jpg`;
      await writeFile(join(dir, name), b);
      saved.push({ file: join(dir, name), url: `/uploads/closed/${name}` });
    }
    const row = await prisma.$transaction(async (tx) => {
      const visit = await tx.closedVisit.create({
        data: {
          companyId: i.companyId,
          customerId: client.id,
          locationId: i.vanId,
          userId: i.userId,
          opId: i.opId,
          note: i.note ? i.note.slice(0, 500) : null,
          lat: i.lat,
          lng: i.lng,
          occurredAt: i.occurredAt,
          photos: { create: saved.map((s, n) => ({ url: s.url, sortOrder: n })) },
        },
        select: { id: true },
      });
      await notifyVisit(tx, i.companyId, "clientClosed", visit.id, i.userId, i.clientId, i.occurredAt);
      return visit;
    });
    // The stop of this client on the van's tour of that day is now "visited"
    // (not sold): the tour progress counts the closed shop as a done visit.
    if (i.vanId) {
      await prisma.tourneeStop
        .updateMany({
          where: { clientId: client.id, tournee: { companyId: i.companyId, locationId: i.vanId, date: algiersDayRange(i.occurredAt) } },
          data: { visited: true },
        })
        .catch(() => {});
    }
    return row.id;
  } catch (e) {
    // Don't leave orphan files behind a failed/duplicate insert.
    await Promise.all(saved.map((s) => unlink(s.file).catch(() => {})));
    throw e;
  }
}

/// Clients this van reported closed TODAY (Algiers calendar) — drives the 🔒
/// badge on the clients list / dashboard. The journée is always today's.
export async function closedClientIdsToday(companyId: string, vanId: string, now = new Date()): Promise<string[]> {
  const rows = await prisma.closedVisit.findMany({
    where: { companyId, locationId: vanId, noSaleReason: null, occurredAt: algiersDayRange(now) },
    select: { customerId: true },
  });
  return [...new Set(rows.map((r) => r.customerId))];
}

export async function createNoSaleVisit(i: Omit<ClosedVisitInput, "photos" | "note"> & { reason?: unknown; startedAt: unknown; note?: unknown }) {
  const fail = (code: string): never => { throw Object.assign(new Error(code), { status: 400 }); };
  const vanId = i.vanId;
  if (!vanId) return fail("bad_van");
  const reason = typeof i.reason === "string" ? i.reason : "";
  const note = typeof i.note === "string" ? i.note.trim().slice(0, 500) : "";
  const startedAt = typeof i.startedAt === "number" ? new Date(i.startedAt) : null;
  if (!startedAt || !Number.isFinite(+startedAt) || startedAt > i.occurredAt) return fail("bad_visit_time");
  const day = algiersDayRange(i.occurredAt);
  if (startedAt < day.gte) return fail("bad_visit_time");

  return prisma.$transaction(async (tx) => {
    const previous = await tx.closedVisit.findUnique({
      where: { companyId_opId: { companyId: i.companyId, opId: i.opId } },
      select: { id: true },
    });
    if (previous) return previous.id;
    const [client, settings, document, tour] = await Promise.all([
      tx.customer.findFirst({
        where: { id: i.clientId, companyId: i.companyId, isActive: true },
        select: { id: true, gpsLat: true, gpsLng: true },
      }),
      tx.companySettings.findUnique({ where: { companyId: i.companyId }, select: { noSaleVisitReasons: true } }),
      tx.sale.findFirst({
        where: {
          companyId: i.companyId, clientId: i.clientId, createdById: i.userId, locationId: vanId,
          kind: { in: ["TICKET", "ORDER"] }, status: { not: "CANCELLED" },
          OR: [
            { date: { gte: startedAt, lte: i.occurredAt } },
            { createdAt: { gte: startedAt, lte: i.occurredAt } },
          ],
        },
        select: { id: true },
      }),
      tx.tournee.findFirst({
        where: {
          companyId: i.companyId, locationId: vanId, date: day, startedAt: { lte: i.occurredAt },
          OR: [{ finishedAt: null }, { finishedAt: { gte: i.occurredAt } }],
        },
        orderBy: [{ startedAt: "desc" }, { slot: "asc" }],
        select: { id: true },
      }),
    ]);
    if (!client) return fail("bad_client");
    if (reason ? !visitReasons(settings?.noSaleVisitReasons).includes(reason) : !note) return fail("bad_visit_reason");
    if (document) return fail("visit_has_document");
    const phone = i.lat != null && i.lng != null ? { lat: i.lat, lng: i.lng } : null;
    const customer = client.gpsLat != null && client.gpsLng != null ? { lat: client.gpsLat, lng: client.gpsLng } : null;
    if (!visitWithinRange(phone, customer)) return fail("visit_out_of_range");

    const visit = await tx.closedVisit.create({
      data: {
        companyId: i.companyId, customerId: i.clientId, locationId: vanId, userId: i.userId,
        opId: i.opId, tourneeId: tour?.id, noSaleReason: reason || note, note: reason && note ? note : null, lat: i.lat, lng: i.lng, occurredAt: i.occurredAt,
      },
      select: { id: true },
    });
    if (tour) await tx.tourneeStop.updateMany({
      where: { clientId: i.clientId, tourneeId: tour.id },
      data: { visited: true },
    });
    await notifyVisit(tx, i.companyId, "noSale", visit.id, i.userId, i.clientId, i.occurredAt, reason || note);
    return visit.id;
  });
}

export async function noSaleVisitIds(companyId: string, vanId: string, date: Date): Promise<string[]> {
  const rows = await prisma.closedVisit.findMany({
    where: { companyId, locationId: vanId, noSaleReason: { not: null }, occurredAt: algiersDayRange(date) },
    select: { customerId: true },
    distinct: ["customerId"],
  });
  return rows.map((row) => row.customerId);
}
