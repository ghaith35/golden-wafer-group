import { setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";
import { AdminNotificationInbox } from "@/components/layout/AdminNotifications";
import { getNotificationAdmin } from "@/lib/notifications/admin-session";

export default async function NotificationsPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ from?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  if (!(await getNotificationAdmin())) redirect(`/${locale}/livreur`);
  const { from } = await searchParams;
  const inboxPath = `/${locale}/notifications`;
  const safePath = typeof from === "string" && from.startsWith(`/${locale}/`) &&
    !from.startsWith(inboxPath) && !/[\\%?#\u0000-\u001f]/.test(from) &&
    new URL(from, "https://golden-wafer.invalid").pathname.startsWith(`/${locale}/`);
  return <AdminNotificationInbox backHref={safePath ? from : `/${locale}/dashboard`} />;
}
