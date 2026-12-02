import { setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { loadDriverObjective } from "@/lib/employees/service";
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
  const today = algiersDayKey(now);
  const [data, objective] = await Promise.all([
    ensureDayTours(session.companyId, van.id, today).then(() => loadVanStatistics(session.companyId, van.id, now)),
    loadDriverObjective(session.companyId, session.userId, van.id, today),
  ]);
  return <VanStatisticsClient locale={locale} day={day} vanName={van.name} data={data} objective={objective} />;
}
