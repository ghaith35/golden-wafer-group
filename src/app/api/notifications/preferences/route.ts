import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getNotificationAdmin } from "@/lib/notifications/admin-session";
import { notificationKinds } from "@/lib/notifications/kinds";

const preference = z.object({ kind: z.enum(notificationKinds), enabled: z.boolean() });

export async function PATCH(request: Request) {
  const admin = await getNotificationAdmin();
  if (!admin) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const parsed = preference.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "validation_error" }, { status: 400 });

  const { companyId } = admin;
  const { kind, enabled } = parsed.data;
  const scope = { companyId, role: "Admin" as const, kind };
  if (enabled) {
    await prisma.adminNotificationMute.deleteMany({ where: scope });
  } else {
    await prisma.$transaction(async (tx) => {
      await tx.adminNotificationMute.upsert({
        where: { companyId_role_kind: scope },
        create: scope,
        update: {},
      });
      await tx.adminPushDelivery.updateMany({
        where: { companyId, availableAt: { not: null }, notification: { kind } },
        data: { availableAt: null },
      });
    });
  }
  return NextResponse.json({ ok: true });
}
