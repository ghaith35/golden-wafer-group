import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ClipboardList, PackageCheck, Truck } from "lucide-react";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { dzMoney } from "@/lib/format";
import { orderGroupDestinations } from "@/lib/sales/order-group-destinations";
import type { OrderGroupSummary } from "@/lib/sales/order-groups";
import { BackButton } from "@/components/ui/BackButton";
import { PrintButton } from "@/components/ui/PrintButton";

const labels = {
  ar: { title: "سند تجهيز الطلبات", batch: "المجموعة", date: "تاريخ التأكيد", destinations: "الوجهات", product: "المنتج", ref: "المرجع", qty: "الكمية", unit: "الوحدة", included: "تفاصيل الطلبات", storekeeper: "أمين المخزن", driver: "السائق أو المستلم", internal: "وثيقة داخلية" },
  fr: { title: "Bon de préparation", batch: "Lot", date: "Confirmé le", destinations: "Destinations", product: "Produit", ref: "Réf.", qty: "Quantité", unit: "Unité", included: "Détail des commandes", storekeeper: "Magasinier", driver: "Chauffeur ou réceptionnaire", internal: "Document interne" },
  en: { title: "Batch dispatch sheet", batch: "Batch", date: "Confirmed on", destinations: "Destinations", product: "Product", ref: "Ref.", qty: "Quantity", unit: "Unit", included: "Order details", storekeeper: "Storekeeper", driver: "Driver or receiver", internal: "Internal document" },
} as const;

export default async function BatchDispatchPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  if (session.role === "Livreur") redirect(`/${locale}/livreur`);

  const [group, company, t] = await Promise.all([
    prisma.orderConfirmationGroup.findFirst({
      where: { id, companyId: session.companyId },
      select: { id: true, createdAt: true, summary: true },
    }),
    prisma.company.findUnique({
      where: { id: session.companyId },
      select: { name: true, logoUrl: true, address: true, phone: true },
    }),
    getTranslations("commandes"),
  ]);
  if (!group || !company) notFound();

  const summary = group.summary as unknown as OrderGroupSummary;
  const destinations = orderGroupDestinations(summary);
  const products = [...summary.products].sort((a, b) => a.name.localeCompare(b.name, locale));
  const productById = new Map(products.map((product) => [product.id, product]));
  const batch = group.id.slice(0, 8).toUpperCase();
  const lang = locale === "ar" || locale === "en" ? locale : "fr";
  const l = labels[lang];
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const confirmed = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Algiers" }).format(group.createdAt);
  const total = dzMoney(summary.orders.reduce((sum, order) => sum + order.total, 0));
  const col = "px-2.5 py-2 text-start";
  const count = "px-2.5 py-2 text-end tabular-nums";

  return (
    <div dir={lang === "ar" ? "rtl" : "ltr"} className="batch-dispatch min-h-screen bg-neutral-200 px-2 py-4 sm:px-5 print:bg-white print:p-0">
      <div className="mx-auto mb-3 flex max-w-[210mm] items-center justify-between gap-3 print:hidden">
        <BackButton fallback={`/${locale}/commandes`} />
        <PrintButton label={t("groups.printBatch")} className="min-h-11 rounded-xl bg-[#c9951a] px-4 py-2 text-sm font-black text-[#181105] shadow" />
      </div>

      <article className="mx-auto w-full max-w-[210mm] bg-white text-[#201a10] shadow-2xl print:max-w-none print:shadow-none">
        <header className="batch-keep border-b-[5px] border-[#c9951a] bg-linear-to-br from-[#101013] via-[#201a0f] to-[#37270d] px-4 py-5 text-white sm:px-8 sm:py-7 print:px-5">
          <div className="flex items-center gap-3 sm:gap-5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={company.logoUrl || "/icons/logo-192.png"} alt="" className="size-14 shrink-0 rounded-xl bg-white p-1.5 object-contain sm:size-20" />
            <div className="min-w-0 flex-1">
              <div className="break-words text-base font-extrabold text-[#f7dda0] sm:text-xl">{company.name}</div>
              <div className="mt-1 space-y-1 break-words text-xs text-white/85">
                {company.address && <div>{company.address}</div>}
                {company.phone && <bdi dir="ltr">{company.phone}</bdi>}
              </div>
            </div>
            <div className="shrink-0 rounded-lg border border-[#dcb65d]/60 px-2 py-2 text-center sm:px-4">
              <div className="text-[10px] font-semibold uppercase text-[#f7dda0]">{l.batch}</div>
              <bdi className="text-sm font-black tracking-wider sm:text-lg">{batch}</bdi>
            </div>
          </div>
          <h1 className="mt-5 text-2xl font-black leading-tight sm:text-4xl">{l.title}</h1>
          <p className="mt-2 text-xs text-white/85">{l.date} · <bdi>{confirmed}</bdi></p>
        </header>

        <div className="space-y-5 p-3 sm:p-7 print:p-4">
          <dl className="batch-keep grid grid-cols-2 gap-2 sm:grid-cols-4 print:grid-cols-4">
            {[
              [l.destinations, number.format(destinations.length)],
              [t("groups.orders"), number.format(summary.orders.length)],
              [t("groups.products"), number.format(products.length)],
              [t("total"), total],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-lg border border-[#e5d4aa] bg-[#fcf7e9] px-2.5 py-2">
                <dt className="text-[11px] font-semibold text-[#66532b]">{label}</dt>
                <dd className="mt-1 break-words text-base font-black tabular-nums sm:text-lg"><bdi>{value}</bdi></dd>
              </div>
            ))}
          </dl>

          <section className="space-y-3">
            <h2 className="batch-heading flex items-center gap-2 text-base font-black"><PackageCheck size={19} aria-hidden="true" />{t("groups.pickList")}</h2>
            {destinations.map((destination) => (
              <table key={destination.key} className="batch-table w-full table-fixed border-collapse border border-[#ded5c3] text-[11px] sm:text-xs">
                <colgroup><col /><col className="w-[22%]" /><col className="w-[16%]" /><col className="w-[19%]" /></colgroup>
                <thead>
                  <tr className="bg-[#241b0e] text-white">
                    <th colSpan={4} className={col}>
                      <div className="flex items-center gap-2">
                        <Truck size={16} className="shrink-0 text-[#f7dda0]" aria-hidden="true" />
                        <bdi className="min-w-0 flex-1 break-words text-sm font-extrabold">{destination.name ?? t("groups.unassigned")}</bdi>
                        <span className="shrink-0 text-[10px] font-semibold text-[#f7dda0]">{t("groups.orders")} · {number.format(destination.orders.length)}</span>
                      </div>
                    </th>
                  </tr>
                  <tr className="bg-[#f6ebcf] text-[#5c4316]">
                    <th className={col}>{l.product}</th><th className={col}>{l.ref}</th><th className={count}>{l.qty}</th><th className={col}>{l.unit}</th>
                  </tr>
                </thead>
                <tbody>
                  {products.filter((product) => destination.quantities.has(product.id)).map((product) => (
                    <tr key={product.id} className="border-t border-[#e9e1d1] even:bg-[#faf7ef]">
                      <th scope="row" className={`${col} break-words font-bold`}><bdi>{product.name}</bdi></th>
                      <td className={`${col} break-words text-neutral-600`}><bdi>{product.reference ?? "—"}</bdi></td>
                      <td className={`${count} font-black`}><bdi>{number.format(destination.quantities.get(product.id) ?? 0)}</bdi></td>
                      <td className={`${col} break-words`}><bdi>{product.unit ?? "—"}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          </section>

          <section className="space-y-3 border-t-2 border-[#c9951a] pt-4">
            <h2 className="batch-heading flex items-center gap-2 text-base font-black"><ClipboardList size={19} aria-hidden="true" />{l.included}</h2>
            {destinations.flatMap((destination) => destination.orders.map((order) => (
              <table key={order.id} className="batch-table w-full table-fixed border-collapse border border-[#ded5c3] text-[11px] sm:text-xs">
                <colgroup><col /><col className="w-[19%]" /><col className="w-[22%]" /></colgroup>
                <thead>
                  <tr className="bg-[#f6ebcf]">
                    <th colSpan={3} className={col}>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="min-w-0 break-words"><bdi>{order.number}</bdi>{order.client && <> · <bdi>{order.client}</bdi></>}</span>
                        <bdi className="text-xs font-black">{dzMoney(order.total)}</bdi>
                      </div>
                      <p className="mt-0.5 text-[10px] font-medium text-[#66532b]">{destination.name ?? t("groups.unassigned")}</p>
                    </th>
                  </tr>
                  <tr className="text-[#5c4316]">
                    <th className={col}>{l.product}</th><th className={count}>{l.qty}</th><th className={col}>{l.unit}</th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item) => {
                    const product = productById.get(item.productId);
                    return (
                      <tr key={item.productId} className="border-t border-[#e9e1d1] even:bg-[#faf7ef]">
                        <th scope="row" className={`${col} break-words font-semibold`}><bdi>{product?.name ?? item.productId}</bdi></th>
                        <td className={`${count} font-bold`}><bdi>{number.format(item.quantity)}</bdi></td>
                        <td className={`${col} break-words`}><bdi>{product?.unit ?? "—"}</bdi></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )))}
          </section>

          <footer className="batch-keep space-y-4 pt-2">
            <div className="grid grid-cols-2 gap-2">
              {[l.storekeeper, l.driver].map((role) => (
                <div key={role} className="min-h-20 rounded-lg border border-[#ded5c3] px-3 py-2 text-xs font-bold">{role}</div>
              ))}
            </div>
            <div className="flex justify-between gap-2 border-t border-[#c9951a] pt-2 text-[10px] font-semibold text-[#66532b]">
              <span>{l.internal} · {company.name}</span><bdi>{batch}</bdi>
            </div>
          </footer>
        </div>
      </article>

      <style>{`
        @page { size: A4; margin: 10mm; }
        .batch-dispatch { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
        .batch-table thead { display: table-header-group; }
        .batch-keep, .batch-table tr { break-inside: avoid; }
        .batch-heading { break-after: avoid; }
        @media print {
          body { background: #fff !important; }
          [data-shell-content] { padding: 0 !important; }
          [data-shell-content] main { padding: 0 !important; }
          .gw-watermark { display: none !important; }
        }
      `}</style>
    </div>
  );
}
