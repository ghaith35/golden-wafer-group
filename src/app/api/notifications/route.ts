import { NextResponse } from "next/server";
import { getNotificationAdmin } from "@/lib/notifications/admin-session";
import { prisma } from "@/lib/db";

const PAGE_SIZE = 40;

export async function GET(request: Request) {
  const session = await getNotificationAdmin();
  if (!session) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const { companyId, userId } = session;
  const visible = { companyId, suppressed: false };
  const before = new URL(request.url).searchParams.get("before");
  if (before && before.length > 250) return NextResponse.json({ error: "invalid_key" }, { status: 400 });
  const [notifications, unread] = await Promise.all([
    prisma.adminNotification.findMany({
      where: visible,
      orderBy: [{ createdAt: "desc" }, { key: "desc" }],
      ...(before ? { cursor: { companyId_key: { companyId, key: before } }, skip: 1 } : {}),
      take: PAGE_SIZE + 1,
      include: { reads: { where: { userId }, select: { key: true } } },
    }),
    prisma.adminNotification.count({ where: { ...visible, reads: { none: { userId } } } }),
  ]);
  const rows = notifications.slice(0, PAGE_SIZE).map(({ reads, companyId, key, kind, details, href, occurredAt, createdAt }) => ({
    companyId, key, kind, details, href, occurredAt, createdAt, read: reads.length > 0,
  }));
  return NextResponse.json({ rows, unread, next: notifications.length > PAGE_SIZE ? rows.at(-1)?.key : null });
}

export async function POST(request: Request) {
  const session = await getNotificationAdmin();
  if (!session) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const { companyId, userId } = session;
  const { key } = await request.json().catch(() => ({}));
  if (typeof key !== "string" || !key || key.length > 250) {
    return NextResponse.json({ error: "invalid_key" }, { status: 400 });
  }
  const notification = await prisma.adminNotification.findUnique({
    where: { companyId_key: { companyId, key }, suppressed: false },
    select: { key: true },
  });
  if (!notification) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await prisma.adminNotificationRead.upsert({
    where: { companyId_userId_key: { companyId, userId, key } },
    create: { companyId, userId, key },
    update: {},
  });
  return NextResponse.json({ ok: true });
}
