import { setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { dayBounds } from "@/lib/livreur/day-access";
import { vanDebtors } from "@/lib/livreur/van-clients";
import { canSell } from "@/lib/staff-permissions";
import { getLivreurVan } from "../../_data";
import { parseDay } from "../../_days";
import { ClientDebts } from "./ClientDebts";

export default async function ClientDebtsPage({ params }: { params: Promise<{ locale: string; day: string }> }) {
  const { locale, day } = await params;
  setRequestLocale(locale);
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  const date = parseDay(day);
  if (!date) redirect(`/${locale}/livreur`);
  if (!canSell(session.role)) redirect(`/${locale}/livreur/${day}/dashboard`);
  const van = await getLivreurVan(session.companyId, session.userId);
  if (!van) redirect(`/${locale}/livreur`);

  const clients = await prisma.customer.findMany({
    where: vanDebtors(session.companyId, van.id, dayBounds(date)),
    select: { id: true, name: true, code: true, phone: true, balance: true, secteur: { select: { name: true } } },
    orderBy: [{ balance: "desc" }, { name: "asc" }, { id: "asc" }],
  });
  return <ClientDebts locale={locale} day={day} vanName={van.name}
    clients={clients.map(({ secteur, balance, ...client }) => ({ ...client, sector: secteur?.name ?? null, balance: Number(balance) }))} />;
}
