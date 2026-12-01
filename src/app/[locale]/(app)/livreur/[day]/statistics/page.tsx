import { setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { loadVanStatistics } from "@/lib/livreur/van-statistics";
import { algiersDayKey } from "@/lib/tournees/days";
import { ensureDayTours } from "@/lib/tournees/plans";
import { getLivreurVan } from "../../_data";
import { parseDay } from "../../_days";
import { VanStatisticsClient } from "./VanStatisticsClient";

export default async function VanStatisticsPage({ params }: { params: Promise<{ locale: string; day: string }> }) {
  const { locale, day } = await params;
  setRequestLocale(locale);
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  if (!parseDay(day)) redirect(`/${locale}/livreur`);
  const van = await getLivreurVan(session.companyId, session.userId);
  if (!van) redirect(`/${locale}/livreur`);
  const now = new Date();
  await ensureDayTours(session.companyId, van.id, algiersDayKey(now));
  const data = await loadVanStatistics(session.companyId, van.id, now);
  return <VanStatisticsClient locale={locale} day={day} vanName={van.name} data={data} />;
}
