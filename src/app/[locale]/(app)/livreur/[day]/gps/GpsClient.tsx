"use client";

import { toast as ui } from "@/lib/toast";
import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { CustomerVisitActions } from "@/components/livreur/CustomerVisitActions";
import { canSell } from "@/lib/staff-permissions";
import { NoSaleVisitDialog } from "@/components/livreur/NoSaleVisitDialog";
import { openCustomerVisit, startCustomerVisit, useCustomerVisits, type CustomerVisits } from "@/lib/livreur/use-customer-visits";
import { useRouter } from "next/navigation";
import { ArrowLeft, Phone, Navigation, Crosshair } from "lucide-react";
import { goPage, getOutbox } from "@/lib/sync/client";
import { ClosedShopSheet } from "./ClosedShopSheet";
import { haversineM, formatMeters } from "@/lib/geo-math";
import { proximityOf, PROX_CARD, PROX_HEX } from "@/lib/proximity";
import { RefreshButton } from "@/components/livreur/RefreshButton";
import { ClientVisitBadge } from "@/components/livreur/ClientVisitBadge";
import { ClientName } from "@/components/clients/ClientName";
import { cn } from "@/lib/utils";

// Leaflet needs `window` — browser-only.
const ProximityMap = dynamic(() => import("@/components/map/ProximityMap").then((m) => m.ProximityMap), {
  ssr: false,
  loading: () => <div className="h-[320px] animate-pulse rounded-2xl bg-(--bg-sunken)" />,
});

type C = {
  id: string; code: string; name: string; phone: string | null;
  lat: number; lng: number; secteurId: string | null; secteurName: string | null;
};
type Filter = "all" | "today" | "sector" | `s:${string}`;

export function GpsClient({
  locale, day, hasStarted, closedToday, todayIds, todaySecteurIds, clients, labels, visits, role,
}: {
  locale: string;
  day: string;
  hasStarted: boolean;
  closedToday: string[];
  todayIds: string[];
  /// Sectors of today's tours (a van can run two).
  todaySecteurIds: string[];
  clients: C[];
  visits: CustomerVisits;
  role: string;
  labels: Record<string, string>;
}) {
  const router = useRouter();
  const tVisit = useTranslations("noSaleVisit");
  const tStats = useTranslations("vanStatistics.stop");
  const { visitedClients, soldClients, returningVisit, setReturningVisit, closeReturningVisit, reasons } = useCustomerVisits(day, visits);
  const returningClient = clients.find((client) => client.id === returningVisit?.clientId);
  const [filter, setFilterRaw] = useState<Filter>(() =>
    clients.some((c) => c.secteurId && todaySecteurIds.includes(c.secteurId)) ? "sector" : "all",
  );
  const setFilter = (f: Filter) => {
    setFilterRaw(f);
    setNonce((n) => n + 1); // re-fit the map to the new set
  };
  const [pos, setPos] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [nonce, setNonce] = useState(0);
  /// Clients reported closed today: the server's list + reports still waiting
  /// in this phone's outbox (offline).
  const [closedIds, setClosedIds] = useState<Set<string>>(() => new Set(closedToday));
  const [sheetFor, setSheetFor] = useState<{ id: string; name: string; code: string } | null>(null);
  useEffect(() => {
    getOutbox()
      .then((ops) => {
        const ids = ops.filter((o) => o.kind === "client-closed").map((o) => String((o.payload as { clientId?: unknown }).clientId ?? ""));
        if (ids.length) setClosedIds((s) => new Set([...s, ...ids]));
      })
      .catch(() => {});
  }, []);

  /// Native-aware GPS fix (works offline — it is the phone's own receiver).
  function locate(silent = false) {
    if (!silent) setLocating(true);
    return import("@/lib/van-gps")
      .then(async (m) => {
        const f = await m.getGpsFix(silent ? 0 : 15000);
        if (f) setPos({ lat: f.lat, lng: f.lng });
      })
      .catch(() => {})
      .finally(() => {
        if (!silent) setLocating(false);
      });
  }
  /// Live GPS: first fix on open, then a fresh one every 5 s (no overlap —
  /// the next tick waits for the previous fix; paused while the tab is hidden).
  useEffect(() => {
    let stop = false;
    let busy = false;
    const tick = async () => {
      if (stop || busy || document.hidden) return;
      busy = true;
      await locate(true);
      busy = false;
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount-time GPS fix
    void locate();
    const id = window.setInterval(() => void tick(), 5000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const todaySet = useMemo(() => new Set(todayIds), [todayIds]);
  const todayCount = clients.filter((c) => todaySet.has(c.id)).length;
  const sectors = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const c of clients) {
      if (!c.secteurId) continue;
      const e = m.get(c.secteurId) ?? { name: c.secteurName ?? "—", n: 0 };
      e.n++;
      m.set(c.secteurId, e);
    }
    return [...m].map(([id, v]) => ({ id, ...v })).sort((a, b) => a.name.localeCompare(b.name, locale));
  }, [clients, locale]);
  const todaySectors = sectors.filter((s) => todaySecteurIds.includes(s.id));
  const todaySector = todaySectors.length
    ? { name: todaySectors.map((s) => s.name).join(" + "), n: todaySectors.reduce((a, s) => a + s.n, 0) }
    : null;
  const otherSectors = sectors.filter((s) => !todaySecteurIds.includes(s.id));

  const rows = useMemo(() => {
    const base = clients.filter((c) =>
      filter === "all" ? true
        : filter === "today" ? todaySet.has(c.id)
        : filter === "sector" ? !!c.secteurId && todaySecteurIds.includes(c.secteurId)
        : c.secteurId === filter.slice(2)
    );
    const withDist = base.map((c) => {
      const d = pos ? haversineM(pos.lat, pos.lng, c.lat, c.lng) : null;
      return { ...c, distM: d, prox: proximityOf(d) };
    });
    // Nearest first once we know where the driver is.
    return pos ? withDist.sort((a, b) => (a.distM ?? 0) - (b.distM ?? 0)) : withDist;
  }, [clients, filter, todaySet, todaySecteurIds, pos]);


  const coloredRows = rows.map((row) => ({ ...row, color: soldClients.has(row.id) ? "sold" as const : visitedClients.has(row.id) ? "visited" as const : row.prox }));
  const counts = { near: 0, mid: 0, far: 0, visited: 0, sold: 0 };
  for (const row of coloredRows) if (row.color !== "none") counts[row.color]++;

  const chip = (active: boolean) =>
    cn(
      "h-10 shrink-0 rounded-full px-4 text-xs font-black transition-colors active:scale-95",
      active ? "bg-gradient-brand text-(--brand-contrast) shadow" : "border border-(--border-default) bg-(--bg-overlay)"
    );

  const mapsUrl = (c: C) =>
    pos
      ? `https://www.google.com/maps/dir/?api=1&origin=${pos.lat},${pos.lng}&destination=${c.lat},${c.lng}&travelmode=driving`
      : `https://www.google.com/maps?q=${c.lat},${c.lng}`;
  const online = typeof navigator === "undefined" || navigator.onLine !== false;

  return (
    <div className="space-y-3 p-3 pb-28 md:p-5 md:pb-28">
      {returningVisit && returningClient && (
        <NoSaleVisitDialog
          client={{ id: returningClient.id, gpsLat: returningClient.lat, gpsLng: returningClient.lng }}
          vanId={visits.vanId}
          startedAt={returningVisit.startedAt}
          reasons={reasons}
          onExit={closeReturningVisit}
        />
      )}
      <div className="flex items-center gap-2">
        <button
          aria-label="back"
          onClick={() => goPage(router, hasStarted ? `/${locale}/livreur/${day}/dashboard` : `/${locale}/livreur/${day}/start`)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-(--border-default)"
        >
          <ArrowLeft size={18} className="rtl:rotate-180" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-black">{labels.title} ({rows.length})</h1>
          <p className="truncate text-xs opacity-60">{locating ? labels.locating : pos ? "" : labels.noPos}</p>
        </div>
        <button
          onClick={() => void locate()}
          disabled={locating}
          aria-label={labels.refresh}
          title={labels.refresh}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-(--border-default)"
        >
          <Crosshair size={16} className={cn(locating && "animate-spin")} />
        </button>
        <RefreshButton label={labels.refresh} onLocal={() => void locate()} />
      </div>

      {/* Filters: clients · today · today's sector · every other sector. */}
      <div className="sticky top-0 z-10 -mx-3 bg-(--bg-base) px-3 py-1 md:mx-0 md:px-0">
        <div className="flex gap-1.5 overflow-x-auto pb-1" dir={locale === "ar" ? "rtl" : "ltr"}>
          <button type="button" onClick={() => setFilter("all")} className={chip(filter === "all")}>
            {labels.all} ({clients.length})
          </button>
          <button type="button" onClick={() => setFilter("today")} className={chip(filter === "today")}>
            {labels.today} ({todayCount})
          </button>
          {todaySector && (
            <button type="button" onClick={() => setFilter("sector")} className={chip(filter === "sector")}>
              {labels.todaySector} · {todaySector.name} ({todaySector.n})
            </button>
          )}
          {otherSectors.map((s) => (
            <button key={s.id} type="button" onClick={() => setFilter(`s:${s.id}`)} className={chip(filter === `s:${s.id}`)}>
              {s.name} ({s.n})
            </button>
          ))}
        </div>
      </div>

      <ProximityMap
        pins={coloredRows.map((r) => ({ id: r.id, name: r.name, code: r.code, lat: r.lat, lng: r.lng, prox: r.color }))}
        me={pos}
        nonce={nonce}
        height="min(52vh, 420px)"
        onPick={(id) => {
          const c = clients.find((x) => x.id === id);
          if (c) setSheetFor({ id: c.id, name: c.name, code: c.code });
        }}
      />

      {/* Legend with live counts. */}
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-black">
        {(["near", "mid", "far", "visited", "sold"] as const).map((k) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full" style={{ background: PROX_HEX[k] }} />
            {k === "sold" ? tStats("sold") : k === "visited" ? tVisit("visited") : labels[k]} ({counts[k]})
          </span>
        ))}
      </div>

      <div className="space-y-1.5">
        {coloredRows.map((c) => (
          <div key={c.id} className={cn("flex items-center gap-2.5 rounded-2xl border p-3", PROX_CARD[c.color])}>
            <span
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-base font-black text-white"
              style={{ background: PROX_HEX[c.color] }}
            >
              {c.name.trim().charAt(0)}
            </span>
            <button
              type="button"
              onClick={() => setSheetFor({ id: c.id, name: c.name, code: c.code })}
              className="min-w-0 flex-1 text-start"
              aria-label={labels.closedShop}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-sm font-black">
                <ClientName name={c.name} map={false} />
                {(c.color === "visited" || c.color === "sold") && <ClientVisitBadge sold={c.color === "sold"} />}
                {closedIds.has(c.id) && <span className="shrink-0 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">🔒</span>}
              </span>
              <span className="block truncate font-mono text-[11px] opacity-50" dir="ltr">{c.code}</span>
              {c.distM != null && (
                <span className="block truncate text-[11px] font-black" style={{ color: PROX_HEX[c.color] }}>
                  {formatMeters(c.distM, labels.unitM, labels.unitKm)}
                </span>
              )}
            </button>
            {c.phone && (
              <a
                href={`tel:${c.phone.replace(/[^+\d]/g, "")}`}
                aria-label={labels.call}
                title={labels.call}
                className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white", c.color === "sold" ? "bg-[#1e3a8a]" : c.color === "visited" ? "bg-[#1d4ed8]" : "bg-emerald-600")}
              >
                <Phone size={17} />
              </a>
            )}
            {online && (
              <a
                href={mapsUrl(c)}
                target="_blank"
                rel="noreferrer"
                aria-label="GPS"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-(--brand-500)/10 text-(--brand-600)"
              >
                <Navigation size={17} />
              </a>
            )}
          </div>
        ))}
        {rows.length === 0 && <p className="py-6 text-center text-sm opacity-60">{labels.empty}</p>}
      </div>

      {sheetFor && (
        <ClosedShopSheet
          client={sheetFor}
          pos={pos}
          alreadyClosed={closedIds.has(sheetFor.id)}
          labels={labels}
          actions={<CustomerVisitActions
            canTrade={hasStarted || role === "Admin"}
            onSale={canSell(role) ? () => {
              setSheetFor(null);
              openCustomerVisit(router, locale, day, sheetFor.id, "vente");
            } : undefined}
            onOrder={() => {
              setSheetFor(null);
              openCustomerVisit(router, locale, day, sheetFor.id, "commande");
            }}
            onVisit={() => {
              setSheetFor(null);
              setReturningVisit(startCustomerVisit(locale, day, sheetFor.id, true));
            }}
            onCancel={() => setSheetFor(null)}
          />}
          onView={() => {
            setSheetFor(null);
            openCustomerVisit(router, locale, day, sheetFor.id);
          }}
          onClose={() => setSheetFor(null)}
          onSaved={(id, offline) => {
            setClosedIds((s) => new Set([...s, id]));
            ui.success(offline ? labels.closedSavedOffline : labels.closedSaved);
          }}
        />
      )}
    </div>
  );
}
