import { notFound, redirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { DepotLoadSheet } from "@/components/sales/DepotLoadSheet";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { orderDepotTransferWhere } from "@/lib/sales/order-load";

export default async function OrderDepotSheet({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  if (session.role !== "Admin") notFound();

  const order = await prisma.sale.findFirst({
    where: { id, companyId: session.companyId, kind: "ORDER", status: { not: "CANCELLED" } },
    select: { number: true },
  });
  if (!order) notFound();
  const transfer = await prisma.transfer.findFirst({
    where: orderDepotTransferWhere(session.companyId, id),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      date: true,
      company: { select: { name: true } },
      toLocation: { select: { name: true } },
      lines: {
        where: { confirmedQty: { gt: 0 } },
        select: {
          productId: true, confirmedQty: true,
          product: {
            select: {
              name: true, reference: true, baseUnit: { select: { name: true } },
              conversions: {
                where: { factor: { gt: 1 } }, orderBy: { factor: "asc" }, take: 1,
                select: { factor: true, unit: { select: { name: true } } },
              },
            },
          },
        },
      },
    },
  });
  if (!transfer) notFound();

  const rows = transfer.lines.map((line) => {
    const product = line.product;
    const pack = product.conversions[0];
    return {
      productId: line.productId, name: product.name, reference: product.reference,
      quantity: Number(line.confirmedQty), unit: product.baseUnit?.name,
      pack: pack ? { name: pack.unit.name, factor: Number(pack.factor) } : undefined,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, locale));

  return <DepotLoadSheet locale={locale} companyName={transfer.company.name} vanName={transfer.toLocation.name}
    rows={rows} label="order" reference={order.number} createdAt={transfer.date} backHref={`/${locale}/sales/${id}`} />;
}
