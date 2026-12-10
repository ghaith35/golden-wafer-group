import { NextResponse } from "next/server";
import { z } from "zod";
import { getNotificationAdmin } from "@/lib/notifications/admin-session";
import { adminWebPushConfig, isWebPushEndpoint } from "@/lib/notifications/web-push-config";
import { prisma } from "@/lib/db";

const endpoint = z.string().max(4096).refine(isWebPushEndpoint);
const subscription = z.object({
  endpoint,
  keys: z.object({
    p256dh: z.base64url().length(87).refine((key) => Buffer.from(key, "base64url")[0] === 4),
    auth: z.base64url().length(22),
  }),
  locale: z.enum(["ar", "en", "fr"]),
});

export async function GET() {
  const admin = await getNotificationAdmin();
  if (!admin) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const config = adminWebPushConfig();
  return NextResponse.json(config ? { enabled: true, publicKey: config.publicKey } : { enabled: false });
}

export async function PATCH(request: Request) {
  const admin = await getNotificationAdmin();
  if (!admin) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ endpoint }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "validation_error" }, { status: 400 });
  const device = await prisma.adminPushDevice.findFirst({
    where: { token: parsed.data.endpoint, companyId: admin.companyId, userId: admin.userId, webP256dh: { not: null }, webAuth: { not: null } },
    select: { token: true },
  });
  return NextResponse.json({ registered: Boolean(device) });
}

export async function POST(request: Request) {
  const admin = await getNotificationAdmin();
  if (!admin) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!adminWebPushConfig()) return NextResponse.json({ error: "push_unavailable" }, { status: 503 });
  const parsed = subscription.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "validation_error" }, { status: 400 });
  const { endpoint: token, keys, locale } = parsed.data;
  const { companyId, userId } = admin;
  const data = { locale, companyId, userId, webP256dh: keys.p256dh, webAuth: keys.auth };
  await prisma.$transaction(async (tx) => {
    await tx.adminPushDevice.upsert({ where: { token }, create: { token, ...data }, update: data });
    await tx.adminPushDelivery.deleteMany({ where: { token, companyId: { not: companyId } } });
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
  const admin = await getNotificationAdmin();
  if (!admin) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ endpoint }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "validation_error" }, { status: 400 });
  await prisma.adminPushDevice.deleteMany({
    where: { token: parsed.data.endpoint, companyId: admin.companyId, userId: admin.userId, webP256dh: { not: null } },
  });
  return NextResponse.json({ ok: true });
}
