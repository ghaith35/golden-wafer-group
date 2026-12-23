import { setRequestLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { getLivreurVan } from "../../_data";
import { parseDay } from "../../_days";
import { todayTours } from "@/lib/tournees/journee-today";
import { canChooseDay as userCanChooseDay, isDayAllowed } from "@/lib/livreur/day-access";
import { StartClient } from "./StartClient";
import { ensureDayTours, materializePlans } from "@/lib/tournees/plans";
import { pickCurrentTour, sortDayTours } from "@/lib/tournees/day-tours";
import { addDaysKey, algiersDayKey, algiersDayRange } from "@/lib/tournees/days";

/// Interstitial after picking a day: live clock + validate to start.
export default async function LivreurStartPage({
  params,
}: {
  params: Promise<{ locale: string; day: string }>;
}) {
  const { locale, day } = await params;
  setRequestLocale(locale);
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  const date = parseDay(day);
  if (!date) redirect(`/${locale}/livreur`);
  const t = await getTranslations("livreur");
  const van = await getLivreurVan(session.companyId, session.userId);
  if (!van) redirect(`/${locale}/livreur`);

  if (!(await isDayAllowed(session, van.id, date))) redirect(`/${locale}/livreur`);
  const canChoose = await userCanChooseDay(session);

  const selectedKey = day.split("-").map((part, index) => part.padStart(index ? 2 : 4, "0")).join("-");
  const selectedDate = new Date(`${selectedKey}T12:00:00Z`);
  const todayKey = algiersDayKey(new Date());
  const weekday = new Date(`${todayKey}T12:00:00Z`).getUTCDay();
  const monday = addDaysKey(todayKey, -((weekday + 6) % 7));
  const sunday = addDaysKey(monday, 6);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDaysKey(monday, i));
  // The journée (départ / fin) is ALWAYS today's. The picked day only decides
  // which tour — its clients and sector — is shown (stops count below).
  const jTours = await todayTours(session.companyId, van.id);
  const tournee = pickCurrentTour(jTours);
  if (canChoose) await materializePlans(session.companyId, { fromKey: monday, toKey: sunday, vanId: van.id }).catch(() => {});
  if (!canChoose || !weekDays.includes(selectedKey)) await ensureDayTours(session.companyId, van.id, selectedKey);
  const viewTours = sortDayTours(
    await prisma.tournee.findMany({
      where: { companyId: session.companyId, locationId: van.id, date: algiersDayRange(selectedDate) },
      select: { id: true, slot: true, createdAt: true, status: true, startedAt: true, finishedAt: true, secteur: { select: { name: true } }, _count: { select: { stops: true } } },
    }),
  );
  const viewTour = pickCurrentTour(viewTours);
  const weekTours = canChoose ? await prisma.tournee.findMany({
    where: { companyId: session.companyId, locationId: van.id, date: {
      gte: algiersDayRange(new Date(`${monday}T12:00:00Z`)).gte,
      lt: algiersDayRange(new Date(`${sunday}T12:00:00Z`)).lt,
    } },
    select: { date: true, secteur: { select: { name: true } } },
    orderBy: [{ slot: "asc" }, { createdAt: "asc" }],
  }) : [];
  const sectorNames = (items: { secteur: { name: string } | null }[]) => [...new Set(items.flatMap((tour) => tour.secteur ? [tour.secteur.name] : []))];

  return (
    <StartClient
      locale={locale}
      day={day}
      dateIso={selectedDate.toISOString()}
      vanName={van.name}
      selectedSectors={sectorNames(viewTours)}
      weekDays={weekDays.map((key) => ({ key, sectors: sectorNames(weekTours.filter((tour) => algiersDayKey(tour.date) === key)) }))}
      tours={jTours.map((x) => ({ id: x.id, secteurName: x.secteur?.name ?? null, stopsCount: x._count.stops, startedAt: x.startedAt ? new Date(x.startedAt).toISOString() : null, finishedAt: x.finishedAt ? new Date(x.finishedAt).toISOString() : null }))}
      tourneeId={tournee?.id ?? null}
      startedAt={tournee?.startedAt ? new Date(tournee.startedAt).toISOString() : null}
      stopsCount={viewTour?._count.stops ?? 0}
      canChooseDay={canChoose}
      labels={{ startDay: t("startDay"), clients: t("clients"), gpsWhy: t("gpsWhy"), gpsDenied: t("gpsDenied"), gpsGranted: t("gpsGranted"), dayQueued: t("dayQueued"), tourOf: t.raw("tourOf") as string, tourRunning: t("tourRunning"), tourDone: t("tourDone"), tourWait: t("tourWait"), finishOtherFirst: t("finishOtherFirst") }}
    />
  );
}
