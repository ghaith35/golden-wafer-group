import { NextResponse } from "next/server";
import { z } from "zod";
import { getNotificationAdmin } from "@/lib/notifications/admin-session";
import { prisma } from "@/lib/db";

const schema = z.object({ token: z.string().min(20).max(4096).refine((token) => !token.includes("://")), locale: z.enum(["ar", "en", "fr"]) });

export async function POST(request: Request) {
  const session = await getNotificationAdmin();
  if (!session) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const result = schema.safeParse(await request.json().catch(() => null));
  if (!result.success) return NextResponse.json({ error: "validation_error" }, { status: 400 });
  const { token, locale } = result.data;
  const { companyId, userId } = session;
  await prisma.$transaction(async (tx) => {
    await tx.adminPushDevice.upsert({
      where: { token },
      create: { token, locale, companyId, userId },
      update: { locale, companyId, userId },
    });
    await tx.adminPushDelivery.deleteMany({ where: { token, companyId: { not: companyId } } });
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
  const session = await getNotificationAdmin();
  if (!session) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = z.object({ token: schema.shape.token }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "validation_error" }, { status: 400 });
  await prisma.adminPushDevice.deleteMany({ where: { token: parsed.data.token, companyId: session.companyId, userId: session.userId } });
  return NextResponse.json({ ok: true });
}
