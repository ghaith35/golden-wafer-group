import { GoogleAuth } from "google-auth-library";
import { prisma } from "@/lib/db";

const bodies: Record<string, string> = {
  ar: "لديك إشعار إداري جديد. افتح التطبيق للاطلاع عليه.",
  fr: "Vous avez une nouvelle notification. Ouvrez l’application pour la consulter.",
  en: "You have a new admin notification. Open the app to view it.",
};

export async function dispatchAdminPush(project: string) {
  const now = new Date();
  const deliveries = await prisma.adminPushDelivery.findMany({
    where: { availableAt: { lte: now } },
    include: { device: { include: { user: { select: { isActive: true, companyId: true, role: true } } } } },
    orderBy: { availableAt: "asc" },
    take: 50,
  });
  if (deliveries.length === 0) return { sent: 0, failed: 0 };
  const auth = new GoogleAuth({
    credentials: process.env.FCM_SERVICE_ACCOUNT_JSON ? JSON.parse(process.env.FCM_SERVICE_ACCOUNT_JSON) : undefined,
    scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
  });
  const accessToken = await auth.getAccessToken();
  if (!accessToken) throw new Error("No Firebase access token");

  let sent = 0;
  let failed = 0;
  for (const { token, companyId, key, device, availableAt, attempts } of deliveries) {
    const where = { token, companyId, key, availableAt };
    if (device.companyId !== companyId || device.user.companyId !== companyId || device.user.role !== "Admin" || !device.user.isActive) {
      await prisma.adminPushDelivery.updateMany({ where, data: { availableAt: null } });
      continue;
    }
    // A lease lets a later worker retry if this process exits mid-send.
    const lease = new Date(Date.now() + 60_000);
    const claimed = await prisma.adminPushDelivery.updateMany({ where, data: { availableAt: lease, attempts: { increment: 1 } } });
    if (!claimed.count) continue;

    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ message: {
        token,
        notification: { title: "Golden Wafer Group", body: bodies[device.locale] ?? bodies.fr },
        android: { notification: { tag: key } },
        data: { notificationKey: key },
      } }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const leaseWhere = { token, companyId, key, availableAt: lease };
    if (response?.ok) {
      await prisma.adminPushDelivery.updateMany({ where: leaseWhere, data: { availableAt: null } });
      sent++;
      continue;
    }
    const error = await response?.json().catch(() => null);
    if (error?.error?.details?.some((detail: { errorCode?: string }) => detail.errorCode === "UNREGISTERED")) {
      await prisma.adminPushDevice.deleteMany({ where: { token, companyId, userId: device.userId } });
      continue;
    }
    const delay = Math.min(3_600_000, 30_000 * 2 ** Math.min(attempts, 7));
    await prisma.adminPushDelivery.updateMany({ where: leaseWhere, data: { availableAt: new Date(Date.now() + delay) } });
    failed++;
  }
  return { sent, failed };
}
