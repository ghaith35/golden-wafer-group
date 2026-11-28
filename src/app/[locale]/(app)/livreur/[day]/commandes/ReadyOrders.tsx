"use client";

import { useEffect } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft, ChevronRight, Clock, Crosshair, MapPin, Navigation, Package, Phone, Truck } from "lucide-react";
import { ClientName } from "@/components/clients/ClientName";
import { UnsyncedBadge } from "@/components/sync/UnsyncedBadge";
import { clientMapsUrl } from "@/lib/clients/display";
import { rowDistM, sortClosestFirst } from "@/lib/clients/proximity-sort";
import { dzMoney, fmtDT } from "@/lib/format";
import { useLivePosition, useSavedDistances } from "@/lib/geo";
import { formatMeters } from "@/lib/geo-math";
import { PROX_HEX, proximityOf } from "@/lib/proximity";
import { cn } from "@/lib/utils";
import type { Row } from "./VanOrdersClient";

const ACTION = "flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-xl px-1.5 py-2 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-45";

export function ReadyOrders({
  rows,
  queuedIds,
  onBack,
  onOpen,
  onDeliver,
}: {
  rows: Row[];
  queuedIds: string[];
  onBack: () => void;
  onOpen: (row: Row) => void;
  onDeliver: (row: Row) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("livreur");
  const tg = useTranslations("tournees");
  const ts = useTranslations("sales");
  const tc = useTranslations("common");
  const units = { unitM: tg("unitM"), unitKm: tg("unitKm"), unitMin: tg("unitMin") };
  const { raw } = useSavedDistances(units);
  const { pos, locating, geoError, locate } = useLivePosition();
  const stops = rows.map((row) => {
    const { gpsLat, gpsLng } = row.client ?? {};
    const hasGps = !!clientMapsUrl(gpsLat, gpsLng);
    return { id: row.id, row, hasGps, gpsLat: hasGps ? gpsLat : null, gpsLng: hasGps ? gpsLng : null };
  });
  const hasLocations = stops.some((stop) => stop.hasGps);

  useEffect(() => {
    if (hasLocations) locate();
  }, [hasLocations, locate]);

  const savedDistances = new Map(
    stops.map(({ id, row, hasGps }) => [id, hasGps && row.client ? raw.get(row.client.id)?.distM : null])
  );
  const savedDist = (id: string) => pos ? null : savedDistances.get(id);
  const ranked = sortClosestFirst(stops, pos, savedDist).map((stop) => ({
    ...stop,
    distance: rowDistM(stop, pos, savedDist),
  }));
  const hasDistances = ranked.some((stop) => stop.distance != null);
  const ordered = hasDistances ? ranked.filter((stop) => stop.hasGps).concat(ranked.filter((stop) => !stop.hasGps)) : ranked;
  const sortLabel = hasDistances ? t(pos ? "readyNearest" : "readySaved") : t("readyRecent");
  const count = new Intl.NumberFormat(locale);

  return (
    <>
      <header className="overflow-hidden rounded-3xl border border-(--border-default) bg-(--bg-overlay) shadow-sm">
        <div className="flex items-center gap-3 bg-linear-to-br from-emerald-500/15 via-emerald-500/5 to-transparent p-3 sm:p-4">
          <button
            type="button"
            aria-label={t("backToDash")}
            onClick={onBack}
            className="grid size-11 shrink-0 place-items-center rounded-xl border border-(--border-default) bg-(--bg-overlay) hover:bg-(--bg-sunken)"
          >
            <ArrowLeft size={18} className="rtl:rotate-180" aria-hidden />
          </button>
          <h1 className="min-w-0 flex-1 text-xl leading-tight font-black sm:text-2xl">{t("ready")}</h1>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-2.5 py-2 text-sm font-black text-white">
            <Truck size={18} aria-hidden /> <span>{count.format(rows.length)}</span>
          </span>
        </div>
        {hasLocations && (
          <div className="flex items-center justify-between gap-2 border-t border-(--border-default) p-2 ps-3 sm:ps-4">
            <div role="status" className="min-w-0 text-xs font-bold">
              <p className="flex items-center gap-1.5"><Navigation size={14} className="shrink-0 text-(--brand-600)" aria-hidden /> {sortLabel}</p>
              {(locating || geoError) && (
                <p className="mt-0.5 text-(--text-secondary)">{locating ? t("gpsLocating") : tg("geoDenied")}</p>
              )}
            </div>
            <button
              type="button"
              onClick={locate}
              disabled={locating}
              className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-(--bg-sunken) px-2.5 text-xs font-bold hover:bg-(--brand-500)/15 disabled:opacity-60"
            >
              <Crosshair size={16} className={cn("shrink-0", locating && "motion-safe:animate-spin")} aria-hidden />
              {t("actualiser")}
            </button>
          </div>
        )}
      </header>
      {ordered.length === 0 ? (
        <div className="grid justify-items-center gap-2 rounded-2xl border border-dashed border-(--border-default) p-8 text-sm font-bold text-(--text-secondary)">
          <Package size={24} aria-hidden />
          <p>{t("empty")}</p>
        </div>
      ) : (
        <ul className="grid gap-2.5">
          {ordered.map(({ row, hasGps, gpsLat, gpsLng, distance }) => {
            const proximity = proximityOf(distance);
            const color = PROX_HEX[proximity];
            const phone = row.client?.phone?.replace(/[^+\d]/g, "");
            const directions = hasGps
              ? `https://www.google.com/maps/dir/?api=1&destination=${Number(gpsLat)},${Number(gpsLng)}&travelmode=driving`
              : null;

            return (
              <li
                key={row.id}
                className="overflow-hidden rounded-2xl border border-s-4 border-(--border-default) bg-(--bg-overlay) shadow-sm"
                style={{
                  borderInlineStartColor: color,
                  backgroundColor: proximity === "none" ? undefined : `color-mix(in srgb, var(--bg-overlay) 90%, ${color})`,
                }}
              >
                <button
                  type="button"
                  onClick={() => onOpen(row)}
                  data-testid="view-doc"
                  className="block w-full p-3 text-start transition-colors hover:bg-(--bg-overlay)/50 focus-visible:outline-2 focus-visible:-outline-offset-2 sm:p-4"
                >
                  <span className="flex items-center gap-2">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-(--bg-overlay) text-(--text-secondary)">
                      <Package size={20} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <ClientName name={row.client?.name} map={false} className="block text-base font-black" />
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold text-(--text-secondary)">
                        <bdi className="font-mono" dir="ltr">{row.number}</bdi>
                        {(distance != null || !hasGps) && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-(--bg-overlay)/80 px-1.5 py-0.5">
                            <MapPin size={12} aria-hidden />
                            {distance == null ? t("proxNone") : <bdi>{pos && "≈ "}{formatMeters(distance, units.unitM, units.unitKm)}</bdi>}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <bdi dir="ltr" className="text-sm font-black tabular-nums sm:text-base">{row.total == null ? "—" : dzMoney(Number(row.total))}</bdi>
                      <ChevronRight size={15} className="text-(--text-secondary) rtl:rotate-180" aria-hidden />
                    </span>
                  </span>
                  <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-(--text-secondary)">
                    <span>{count.format(row._count.lines)} {ts("articles")}</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock size={13} aria-hidden /> <bdi>{fmtDT(row.date as string, locale)}</bdi>
                    </span>
                    {queuedIds.includes(row.id) && <UnsyncedBadge className="px-1.5" />}
                  </span>
                </button>
                <div className="grid grid-cols-3 gap-1.5 border-t border-(--border-default) bg-(--bg-overlay)/65 p-2 sm:gap-2">
                  {phone && /\d/.test(phone) ? (
                    <a href={`tel:${phone}`} className={cn(ACTION, "bg-emerald-700 text-white hover:bg-emerald-800")}>
                      <Phone size={16} className="shrink-0" aria-hidden /> {t("callClient")}
                    </a>
                  ) : (
                    <button type="button" disabled className={cn(ACTION, "bg-(--bg-sunken)")}>
                      <Phone size={16} className="shrink-0" aria-hidden /> {t("callClient")}
                    </button>
                  )}
                  {directions ? (
                    <a href={directions} target="_blank" rel="noreferrer" aria-label={`GPS · ${tc("openMap")}`} className={cn(ACTION, "bg-(--brand-500)/10 text-(--brand-600) hover:bg-(--brand-500)/20")}>
                      <Navigation size={16} className="shrink-0" aria-hidden /> GPS
                    </a>
                  ) : (
                    <button type="button" disabled className={cn(ACTION, "bg-(--bg-sunken)")}>
                      <Navigation size={16} className="shrink-0" aria-hidden /> GPS
                    </button>
                  )}
                  <button type="button" onClick={() => onDeliver(row)} className={cn(ACTION, "bg-(--bg-sunken) hover:bg-emerald-500/15")}>
                    <Truck size={16} className="shrink-0" aria-hidden /> {ts("deliver")}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
