import { setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";
import { NotificationSettings } from "@/components/settings/NotificationSettings";
import { prisma } from "@/lib/db";
import { getNotificationAdmin } from "@/lib/notifications/admin-session";

export default async function NotificationSettingsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const admin = await getNotificationAdmin();
  if (!admin) redirect(`/${locale}/settings`);

  const muted = await prisma.adminNotificationMute.findMany({
    where: { companyId: admin.companyId, role: "Admin" },
    select: { kind: true },
  });
  return <NotificationSettings initialMuted={muted.map(({ kind }) => kind)} />;
}
