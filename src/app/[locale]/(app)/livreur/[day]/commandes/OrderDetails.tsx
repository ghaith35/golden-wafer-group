"use client";

import { Gift, MapPin, Navigation, Package, Phone, Truck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { ProductThumb, useProductImages } from "@/components/products/ProductThumb";
import { clientMapsUrl } from "@/lib/clients/display";
import { dz, dzMoney, fmtDT } from "@/lib/format";
import { cn } from "@/lib/utils";

type Amount = number | string | null;
type Unit = { id: string; name: string };
type Line = {
  id: string;
  productId?: string;
  unitId?: string | null;
  qty: Amount;
  baseQty: Amount;
  unitPrice: Amount;
  remise?: Amount;
  lineTotal: Amount;
  isBonus?: boolean;
  product: {
    name: string;
    reference?: string | null;
    images?: { url: string }[];
    baseUnit?: Unit | null;
    conversions?: { unitId: string; unit: Unit; factor?:number|string }[];
  } | null;
};

export type OrderDetail = {
  id: string;
  number: string;
  status: string;
  updatedAt?: string;
  canEditDraft?: boolean;
  total: Amount;
  paid: Amount;
  date: string;
  remise?: Amount;
  notes?: string | null;
  client: {
    id: string;
    name: string;
    code: string;
    phone: string | null;
    address?: string | null;
    gpsLat?: number | string | null;
    gpsLng?: number | string | null;
  } | null;
  location: { id: string; name: string } | null;
  tier?: { name: string } | null;
  lines: Line[];
};

const STATUS = {
  DRAFT: { label: "draft", color: "bg-amber-500/15 text-amber-800 dark:text-amber-300" },
  CONFIRMED: { label: "confirmed", color: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300" },
  DELIVERED: { label: "delivered", color: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300" },
  INVOICED: { label: "invoiced", color: "bg-(--brand-500)/10 text-(--brand-600)" },
  CANCELLED: { label: "cancelled", color: "bg-red-500/15 text-red-800 dark:text-red-300" },
} as const;

function money(amount: Amount) {
  return amount == null ? "—" : dzMoney(Number(amount), 2);
}

function Metric({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={cn("min-w-0 rounded-lg px-2 py-2", accent ? "bg-(--brand-500)/10" : "bg-(--bg-surface)")}>
      <dt className="text-[11px] leading-tight font-semibold text-(--text-secondary)">{label}</dt>
      <dd className="mt-1 text-[13px] leading-tight font-black tabular-nums wrap-anywhere sm:text-sm"><bdi>{value}</bdi></dd>
    </div>
  );
}

export function OrderDetails({ detail, showLines = true }: { detail: OrderDetail; showLines?: boolean }) {
  const t = useTranslations("livreur");
  const ts = useTranslations("sales");
  const tc = useTranslations("common");
  const t3 = useTranslations("threepack");
  const locale = useLocale();
  const offlineImages = useProductImages();
  const { client, location, tier, lines } = detail;
  const status = STATUS[detail.status as keyof typeof STATUS];
  const phone = client?.phone?.replace(/[^+\d]/g, "");
  const mapUrl = clientMapsUrl(client?.gpsLat, client?.gpsLng);
  const discount = Number(detail.remise ?? 0);
  const subtotal = lines.reduce((sum, line) => sum + Number(line.lineTotal ?? 0), 0);
  const due = detail.total == null ? null : Math.max(0, Number(detail.total) - Number(detail.paid ?? 0));

  return (
    <div className="space-y-4">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <section className="rounded-2xl border border-(--border-default) bg-linear-to-br from-(--brand-500)/12 to-(--bg-overlay) p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1.5">
              <span className={cn("inline-block rounded-full px-2.5 py-1 text-xs font-bold", status?.color ?? "bg-(--bg-sunken)")}>
                {status ? ts(status.label) : detail.status}
              </span>
              {detail.number === "…" && <span className="ms-1 text-xs font-semibold text-(--text-secondary)">{ts("unsynced")}</span>}
              <p className="text-xs font-semibold text-(--text-secondary)"><bdi>{fmtDT(detail.date, locale)}</bdi></p>
            </div>
            <dl className="text-end">
              <dt className="text-xs font-bold text-(--text-secondary)">{ts("total")}</dt>
              <dd className="text-xl leading-tight font-black tabular-nums"><bdi>{money(detail.total)}</bdi></dd>
            </dl>
          </div>
          {(location || tier) && (
            <p className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 border-t border-(--border-default) pt-2 text-xs font-semibold text-(--text-secondary)">
              {location && <span className="inline-flex items-center gap-1"><Truck size={14} aria-hidden /> <bdi>{location.name}</bdi></span>}
              {tier && <span>{ts("tier")} · <bdi>{tier.name}</bdi></span>}
            </p>
          )}
        </section>
        <section className="rounded-2xl border border-(--border-default) bg-(--bg-surface) p-3">
          <div className="flex flex-wrap items-end justify-between gap-1.5">
            <div className="min-w-0">
              <p className="text-xs font-bold text-(--text-secondary)">{ts("client")}</p>
              <p className="mt-0.5 text-base leading-tight font-black wrap-anywhere"><bdi>{client?.name || "—"}</bdi></p>
            </div>
            {client?.code && <p className="font-mono text-xs text-(--text-secondary)"><bdi dir="ltr">{client.code}</bdi></p>}
          </div>
          {client?.address?.trim() && (
            <p className="mt-2 flex items-start gap-1.5 text-xs text-(--text-secondary)">
              <MapPin size={14} className="mt-px shrink-0" aria-hidden /> <bdi className="whitespace-pre-wrap wrap-anywhere">{client.address}</bdi>
            </p>
          )}
          {((phone && /\d/.test(phone)) || mapUrl) && (
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-bold">
              {phone && /\d/.test(phone) && (
                <a href={`tel:${phone}`} aria-label={t("callClient")} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-700 px-3 text-white hover:bg-emerald-800">
                  <Phone size={15} aria-hidden /> <bdi dir="ltr">{client?.phone}</bdi>
                </a>
              )}
              {mapUrl && (
                <a href={mapUrl} target="_blank" rel="noreferrer" aria-label={`GPS · ${tc("openMap")}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-(--brand-500)/10 px-3 text-(--brand-600) hover:bg-(--brand-500)/20">
                  <Navigation size={15} aria-hidden /> GPS
                </a>
              )}
            </div>
          )}
        </section>
      </div>

      {showLines && <section className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-black">
          <Package size={17} className="text-(--brand-600)" aria-hidden /> {ts("articles")}
          <span className="rounded-full bg-(--bg-sunken) px-2 py-0.5 text-xs tabular-nums">{dz(lines.length, 0)}</span>
        </h3>
        {detail.total == null && <p className="text-xs text-(--text-secondary)">{t("orderPricingPending")}</p>}
        {lines.length ? (
          <ul className="grid gap-2.5">
            {lines.map((line) => {
              const { product } = line;
              const name = product?.name || "—";
              const images = product?.images?.length ? product.images.map(({ url }) => url) : offlineImages.get(line.productId ?? "");
              const baseUnit = product?.baseUnit;
              const unit = line.unitId && line.unitId !== baseUnit?.id
                ? product?.conversions?.find((conversion) => conversion.unitId === line.unitId)?.unit
                : baseUnit;
              const baseQty = Number(line.baseQty);
              const qty = Number(line.qty);
              const showBaseQty = baseQty > 0 && (baseQty !== qty || (unit && baseUnit && unit.id !== baseUnit.id));
              const basePrice = showBaseQty && line.lineTotal != null ? Number(line.lineTotal) / baseQty : null;
              const quantity = [dz(qty, 3), unit?.name].filter(Boolean).join(" ");

              return (
                <li key={line.id} className="rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-2.5 shadow-sm sm:p-3">
                  <div className="flex items-center gap-3">
                    <ProductThumb name={name} images={images} className="size-16 rounded-xl [&_img]:object-contain sm:size-[4.5rem]" />
                    <div className="min-w-0 flex-1">
                      <h4 className="text-sm leading-tight font-black wrap-anywhere sm:text-base"><bdi>{name}</bdi></h4>
                      {product?.reference && <p className="mt-1 font-mono text-xs text-(--text-secondary)"><bdi dir="auto">{product.reference}</bdi></p>}
                      {line.isBonus && (
                        <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-800 dark:text-emerald-300">
                          <Gift size={13} aria-hidden /> {t3("free")}
                        </span>
                      )}
                    </div>
                  </div>
                  <dl className="mt-2.5 grid grid-cols-3 gap-1.5">
                    <Metric label={ts("qty")} value={quantity} />
                    <Metric label={unit ? t("orderPriceForUnit", { unit: unit.name }) : ts("price")} value={money(line.unitPrice)} />
                    <Metric label={ts("lineTotal")} value={money(line.lineTotal)} accent />
                  </dl>
                  {(showBaseQty || Number(line.remise ?? 0) > 0) && (
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-(--text-secondary)">
                      {showBaseQty && <span>{baseUnit?.name ?? t("orderBaseQty")} · <bdi>{dz(baseQty, 3)}</bdi></span>}
                      {basePrice != null && <span>{t("orderBasePrice")} · <bdi>{money(basePrice)}</bdi></span>}
                      {Number(line.remise ?? 0) > 0 && <span>{ts("remise")} · <bdi>{money(line.remise ?? null)}</bdi></span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : <p className="rounded-xl bg-(--bg-surface) p-3 text-sm text-(--text-secondary)">{ts("empty")}</p>}
      </section>}

      {detail.notes?.trim() && (
        <section className="rounded-xl border-s-4 border-(--brand-500) bg-(--brand-500)/8 px-3 py-2">
          <h3 className="text-xs font-bold">{ts("notes")}</h3>
          <p className="mt-1 text-sm whitespace-pre-wrap wrap-anywhere"><bdi>{detail.notes}</bdi></p>
        </section>
      )}

      <section className="rounded-2xl border border-(--border-default) bg-(--bg-surface) p-3">
        <dl className="space-y-2 text-sm tabular-nums">
          {discount > 0 && detail.total != null && (
            <>
              <div className="flex justify-between gap-3"><dt>{ts("subtotal")}</dt><dd>{money(subtotal)}</dd></div>
              <div className="flex justify-between gap-3"><dt>{ts("remise")}</dt><dd>−{money(discount)}</dd></div>
            </>
          )}
          <div className="flex justify-between gap-3 font-black"><dt>{ts("total")}</dt><dd>{money(detail.total)}</dd></div>
          <div className="flex justify-between gap-3 text-(--text-secondary)"><dt>{ts("paid")}</dt><dd>{money(detail.paid)}</dd></div>
          <div className="flex justify-between gap-3 border-t border-(--border-default) pt-2 font-black"><dt>{ts("due")}</dt><dd>{money(due)}</dd></div>
        </dl>
      </section>
    </div>
  );
}
