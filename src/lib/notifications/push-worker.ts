import { GoogleAuth } from "google-auth-library";
import { sendNotification } from "web-push";
import { prisma } from "@/lib/db";
import { adminWebPushConfig, isWebPushEndpoint } from "./web-push-config";

const bodies: Record<string, string> = {
  ar: "لديك إشعار إداري جديد. افتح التطبيق للاطلاع عليه.",
  fr: "Vous avez une nouvelle notification. Ouvrez l’application pour la consulter.",
  en: "You have a new admin notification. Open the app to view it.",
};

async function firebaseAccessToken() {
  const auth = new GoogleAuth({
    credentials: process.env.FCM_SERVICE_ACCOUNT_JSON ? JSON.parse(process.env.FCM_SERVICE_ACCOUNT_JSON) : undefined,
    scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
  });
  return auth.getAccessToken();
}

export async function dispatchAdminPush(project: string | undefined) {
  const web = adminWebPushConfig();
  const now = new Date();
  const deliveries = await prisma.adminPushDelivery.findMany({
    where: {
      availableAt: { lte: now },
      OR: [
        ...(project ? [{ device: { webP256dh: null } }] : []),
        ...(web ? [{ device: { webP256dh: { not: null }, webAuth: { not: null } } }] : []),
      ],
    },
    include: { device: { include: { user: { select: { isActive: true, companyId: true, role: true } } } } },
    orderBy: { availableAt: "asc" },
    take: 50,
  });

  let accessToken: Promise<string | null | undefined> | undefined;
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
    const leaseWhere = { token, companyId, key, availableAt: lease };

    let delivered = false;
    let expired = false;
    const body = bodies[device.locale] ?? bodies.fr;
    if (web && device.webP256dh && device.webAuth) {
      if (!isWebPushEndpoint(token)) {
        expired = true;
      } else {
        try {
          await sendNotification({ endpoint: token, keys: { p256dh: device.webP256dh, auth: device.webAuth } },
            JSON.stringify({ key, body, locale: device.locale }),
            { vapidDetails: web, TTL: 3600, timeout: 10_000 });
          delivered = true;
        } catch (error) {
          const code = (error as { statusCode?: number }).statusCode;
          expired = code === 404 || code === 410;
        }
      }
    } else if (project) {
      accessToken ??= firebaseAccessToken().catch(() => null);
      const access = await accessToken;
      if (access) {
        const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`, {
          method: "POST",
          headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
          body: JSON.stringify({ message: {
            token,
            notification: { title: "Golden Wafer Group", body },
            android: { notification: { tag: key } },
            data: { notificationKey: key },
          } }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        delivered = Boolean(response?.ok);
        if (!delivered) {
          const error = await response?.json().catch(() => null);
          expired = Boolean(error?.error?.details?.some((detail: { errorCode?: string }) => detail.errorCode === "UNREGISTERED"));
        }
      }
    }

    if (expired) {
      await prisma.adminPushDevice.deleteMany({ where: { token, companyId, userId: device.userId } });
    } else if (delivered) {
      await prisma.adminPushDelivery.updateMany({ where: leaseWhere, data: { availableAt: null } });
      sent++;
    } else {
      const delay = Math.min(3_600_000, 30_000 * 2 ** Math.min(attempts, 7));
      await prisma.adminPushDelivery.updateMany({ where: leaseWhere, data: { availableAt: new Date(Date.now() + delay) } });
      failed++;
    }
  }
  return { sent, failed };
}
