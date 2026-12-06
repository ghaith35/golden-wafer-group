import { DepotLoadSheet } from "@/components/sales/DepotLoadSheet";
import { notFound, redirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import type { OrderGroupSummary } from "@/lib/sales/order-groups";

export default async function DepotLoadingSheet({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  if (session.role === "Livreur") redirect(`/${locale}/livreur`);

  const [group, company] = await Promise.all([
    prisma.orderConfirmationGroup.findFirst({ where: { id, companyId: session.companyId }, select: { createdAt: true, summary: true } }),
    prisma.company.findUnique({ where: { id: session.companyId }, select: { name: true } }),
  ]);
  if (!group || !company) notFound();
  const summary = group.summary as unknown as OrderGroupSummary;
  if (!summary.depotLoad?.products.length) notFound();

  const { vanName, products } = summary.depotLoad;
  const quantities = new Map(products.map(({ productId, quantity }) => [productId, quantity]));
  const rows = summary.products.flatMap((product) => {
    const quantity = quantities.get(product.id);
    return quantity ? [{ ...product, productId: product.id, quantity }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name, locale));
  return <DepotLoadSheet locale={locale} companyName={company.name} vanName={vanName} rows={rows}
    label="batch" reference={id.slice(0, 8).toUpperCase()} createdAt={group.createdAt} backHref={`/${locale}/commandes`} />;
}
