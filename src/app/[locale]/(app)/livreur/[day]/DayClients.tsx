"use client";

import { useEffect, useState } from "react";
import { ApkOnly } from "@/components/layout/ApkOnly";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Banknote, Clock, Crosshair, Eye, MapPin, Navigation, Phone, QrCode, UserPlus } from "lucide-react";
import QRCode from "qrcode";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { UnsyncedBadge } from "@/components/sync/UnsyncedBadge";
import { useSavedDistances } from "@/lib/geo";
import { useTranslations } from "next-intl";
import { CustomerVisitActions } from "@/components/livreur/CustomerVisitActions";
import { NoSaleVisitDialog } from "@/components/livreur/NoSaleVisitDialog";
import { currentCustomerVisit } from "@/lib/livreur/visit-session";
import { openCustomerVisit, startCustomerVisit, useCustomerVisits } from "@/lib/livreur/use-customer-visits";
import { findSavedClient, getPendingClients, goPage, warmJourneePages, getVanSnapshot, getOutbox } from "@/lib/sync/client";
import { OnlineBadge } from "@/components/sync/OnlineBadge";
import { clientQrPayload } from "@/lib/clients/validation";
import { dzMoney } from "@/lib/format";
import { canSell } from "@/lib/staff-permissions";
import { NewClient } from "./clients/new/NewClient";
import type { AreaScope } from "@/lib/users/area-scope";
import { useLocalDay, useSavedDayTours } from "@/lib/journee";
import { pickCurrentTour } from "@/lib/tournees/day-tours";
import { todaySlug } from "../_days";
import { cn } from "@/lib/utils";
import { ClientName } from "@/components/clients/ClientName";
import { proximityOf, PROX_CARD } from "@/lib/proximity";
import { haversineM } from "@/lib/geo-math";
import { sortClosestFirst } from "@/lib/clients/proximity-sort";
import { RefreshButton } from "@/components/livreur/RefreshButton";
import { clientSearchMatcher } from "@/lib/clients/display";
import { ClosedShopButton, useClosedIds } from "@/components/livreur/ClosedShopButton";

type Client = {
  id: string; name: string; code: string; phone: string | null;
  tierId: string | null; balance: unknown; legacyQr?: string | null;
  gpsLat: number | null; gpsLng: number | null;
  secteurId?: string | null;
  days: string[];
};

/// Step 2 — this day's clients only (the day's tour stops + its sector). Back goes to the journée start page (clock) — never
/// out of the journée flow.
export function DayClients({
  locale,
  day,
  vanName,
  vanId,
  noSaleIds,
  visitDayAt,
  noSaleVisitReasons,
  hasTournee,
  hasStarted: serverHasStarted,
  closedToday = [],
  tours = [],
  tourId = null,
  tourSecteurId = null,
  days,
  sectorName,
  clients: serverClients,
  companyId,
  refs,
  role,
  areaScope,
  labels,
}: {
  locale: string;
  day: string;
  vanName: string;
  vanId: string;
  noSaleIds: string[];
  visitDayAt: number;
  noSaleVisitReasons: string;
  hasTournee: boolean;
  hasStarted: boolean;
  /// Clients this van already reported closed today (🔒 badge).
  closedToday?: string[];
  /// Every tour of the day (a van can run two): chips switch between them.
  tours?: Array<{ id: string; secteurName: string | null; stopsCount: number; running: boolean; done: boolean }>;
  tourId?: string | null;
  /// Sector of the selected tour — preselected in the new-client form.
  tourSecteurId?: string | null;
  days: string[];
  /// Sector of this day's tour (null = none set).
  sectorName?: string | null;
  clients: Client[];
  companyId: string;
  refs: {
    wilayas: Array<{ code: number; nameAr: string; nameFr: string }>;
    secteurs: Array<{ id: string; name: string; wilayaCode: number }>;
    tiers: Array<{ id: string; name: string }>;
  };
  role: string;
  /// Admin-assigned zones for new clients (null = everything).
  areaScope?: AreaScope | null;
  labels: Record<string, string>;
}) {
  const router = useRouter();
  const local = useLocalDay(todaySlug());
  const hasStarted = local.stamp ? !!local.stamp.startedAt && !local.stamp.finishedAt : !local.shifted && serverHasStarted;
  const savedTours = useSavedDayTours(day, local.shifted);
  const savedTour = pickCurrentTour(savedTours);
  const [savedClients, setSavedClients] = useState<Client[]>([]);
  useEffect(() => {
    if (!local.shifted) return;
    let live = true;
    const ids = new Set(savedTour?.stops.map((stop) => stop.client.id) ?? []);
    void getVanSnapshot().then((snapshot) => {
      if (!live) return;
      setSavedClients((snapshot?.clients ?? [])
        .filter((client) => !savedTour || ids.has(client.id))
        .map((client) => ({ ...client, gpsLat: client.gpsLat == null ? null : Number(client.gpsLat), gpsLng: client.gpsLng == null ? null : Number(client.gpsLng), days: [day] })));
    }).catch(() => {});
    return () => { live = false; };
  }, [day, local.shifted, savedTour]);
  const clients = local.shifted ? savedClients : serverClients;
  const [q, setQ] = useState("");
  /// "" = all clients; otherwise one day slug.
  const [dayFilter, setDayFilter] = useState("");
  /// "" = every sector; otherwise one secteur id (chips above the list).
  const [secFilter, setSecFilter] = useState("");
  /// Maps links need connection — hidden offline instead of dead-ending.
  /// Default online so server and client render the same (synced on mount).
  const [online, setOnline] = useState(true);
  useEffect(() => {
    try {
      setOnline(navigator.onLine);
    } catch { /* assume online */ }
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  /// Client detail card (tap a row): QR + phone + GPS + balance, all
  /// on-device — works fully offline. Selling goes through the card.
  const [detailFor, setDetailFor] = useState<Client | null>(null);
  const closedState = useClosedIds(closedToday);
  const tVisit = useTranslations("noSaleVisit");
  const { visitedClients, returningVisit, setReturningVisit, closeReturningVisit, reasons } = useCustomerVisits(day, {
    vanId, noSaleIds, visitDayAt, noSaleVisitReasons,
  });
  const [offlineVisitClient, setOfflineVisitClient] = useState<Client | null>(null);
  const returningClient = returningVisit
    ? [offlineVisitClient, ...clients, ...serverClients].find((entry) => entry?.id === returningVisit.clientId)
    : null;

  function openDetailsAction(action?: "vente" | "commande") {
    if (!detailFor) return;
    setDetailFor(null);
    setQrImg("");
    openCustomerVisit(router, locale, day, detailFor.id, action);
  }

  function closeClientDetails() {
    setDetailFor(null);
    setQrImg("");
    if (!detailFor || new URLSearchParams(window.location.search).get("offlineClient") !== detailFor.id) return;
    const visit = currentCustomerVisit(day, detailFor.id);
    if (!visit) return;
    if (visit.hasDocument) {
      closeReturningVisit();
      goPage(router, visit.listHref);
      return;
    }
    setOfflineVisitClient(detailFor);
    setReturningVisit(visit);
  }


  const [qrImg, setQrImg] = useState("");
  /// Pending client updates (this phone, not yet synced): merged over SSR
  /// rows + detail so an offline edit is visible immediately, everywhere.
  const [upd, setUpd] = useState<Record<string, Record<string, unknown>>>({});
  async function reloadUpd() {
    try {
      const ops = await getOutbox();
      const m: Record<string, Record<string, unknown>> = {};
      for (const o of ops) {
        // Failed ops are excluded: their values aren't server truth (the
        // SyncModal surfaces them for repair/discard instead).
        if (o.kind !== "client-update" || !o.payload || o.error) continue;
        const p = o.payload as Record<string, unknown>;
        const cid = typeof p.clientId === "string" ? p.clientId : null;
        if (cid) m[cid] = { ...(m[cid] ?? {}), ...((p.patch ?? {}) as Record<string, unknown>) };
      }
      setUpd(m);
    } catch {
      /* ignore */
    }
  }
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("offlineClient");
    if (!id) return;
    const cached = serverClients.find((client) => client.id === id);
    if (cached) void showDetail(cached);
    else void findSavedClient(id).then((client) => {
      if (client) void showDetail({ ...client, gpsLat: client.gpsLat == null ? null : Number(client.gpsLat), gpsLng: client.gpsLng == null ? null : Number(client.gpsLng), days: [day] });
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function showDetail(c: Client) {
    // Merge this phone's pending edits so the card shows the latest values.
    const u = upd[c.id];
    setDetailFor(u ? { ...c, ...(u as Partial<Client>) } : c);
    setQrImg("");
    try {
      setQrImg(await QRCode.toDataURL(clientQrPayload(companyId, c.code), { margin: 1, width: 320 }));
    } catch {
      setQrImg("");
    }
  }

  const detailTier = detailFor?.tierId ? refs.tiers.find((t) => t.id === detailFor.tierId)?.name ?? null : null;
  const { locating, geoError, locate, meta, pos, raw } = useSavedDistances({
    unitM: labels.unitM, unitKm: labels.unitKm, unitMin: labels.unitMin,
  });

  // Auto-actualise on entry + warm the journée pages while online.
  // Merge this phone's not-yet-synced clients so the driver sees and can
  // sell to them immediately (⏳ until the sync confirms them).
  const [pending, setPending] = useState<Client[]>([]);
  /// Live position for the proximity colours: a fresh phone fix every 5 s
  /// (local only — the saved road distances are not recomputed each tick).
  const [livePos, setLivePos] = useState<{ lat: number; lng: number } | null>(null);
  useEffect(() => {
    let stop = false;
    let busy = false;
    const tick = async () => {
      if (stop || busy || document.hidden) return;
      busy = true;
      try {
        const m = await import("@/lib/van-gps");
        const f = await m.getGpsFix(0);
        if (!stop && f) setLivePos({ lat: f.lat, lng: f.lng });
      } catch {
        /* keep the last position */
      }
      busy = false;
    };
    const id = window.setInterval(() => void tick(), 5000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);
  /// New-client popup (form embedded, no page navigation).
  const [adding, setAdding] = useState(false);
  async function reloadPending() {
    try {
      const ps = await getPendingClients();
      setPending(
        ps.map((p) => ({
          id: `pending:${p.opId}`, name: p.name, code: p.code,
          phone: p.phone, tierId: p.tierId, balance: 0,
          gpsLat: null, gpsLng: null, days: [] as string[],
        }))
      );
    } catch { /* ignore */ }
  }
  useEffect(() => {
    locate();
    warmJourneePages(locale, day);
    void reloadUpd();
    getPendingClients()
      .then((ps) =>
        setPending(
          ps.map((p) => ({
            id: `pending:${p.opId}`, name: p.name, code: p.code,
            phone: p.phone, tierId: p.tierId, balance: 0,
            gpsLat: null, gpsLng: null, days: [] as string[],
          }))
        )
      )
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!adding) void reloadPending();
  }, [adding]);

  const shortDay = (slug: string) => {
    const [y, m, d] = slug.split("-").map(Number);
    if (!y || !m || !d) return slug;
    return new Date(y, m - 1, d).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "numeric" });
  };

  /// SSR rows with this phone's pending edits merged in (same map as the
  /// detail card, so list and card always agree).
  const effClients = clients.map((c) => (upd[c.id] ? { ...c, ...(upd[c.id] as Partial<Client>) } : c));
  const allRows = [...effClients, ...pending.filter((p) => !clients.some((c) => c.code === p.code))];
  const secOf = (c: unknown) => (c as { secteurId?: string | null }).secteurId || "__";
  const secName = (id: string) => (id === "__" ? "—" : refs.secteurs.find((x) => x.id === id)?.name ?? "—");
  /// Sectors present in the day's clients, biggest first, with their counts.
  const secCounts = new Map<string, number>();
  for (const c of allRows) secCounts.set(secOf(c), (secCounts.get(secOf(c)) ?? 0) + 1);
  const secChips = [...secCounts.entries()].sort((a, b) => b[1] - a[1]);
  const matchesClient = clientSearchMatcher(q);
  const list = allRows.filter(
    (c) =>
      (!dayFilter || (c.days ?? []).includes(dayFilter)) &&
      (!secFilter || secOf(c) === secFilter) &&
      matchesClient(c)
  );
  /// One block per sector (header shown only when the list mixes sectors).
  /// Inside every block the closest clients come first (live GPS, else the
  /// saved fix, else the last synced road distance); clients without GPS
  /// keep their tour order at the end.
  const groups = new Map<string, typeof list>();
  for (const c of list) {
    const k = secOf(c);
    const g = groups.get(k);
    if (g) g.push(c); else groups.set(k, [c]);
  }
  {
    const anchor = livePos ?? pos;
    const roadDist = (id: string) => raw.get(id)?.distM ?? null;
    for (const [k, g] of groups) groups.set(k, sortClosestFirst(g, anchor, roadDist));
  }
  const showHeaders = groups.size > 1;

  const mapsUrl = (c: Client) => {
    if (c.gpsLat == null || c.gpsLng == null) return null;
    const dest = `${c.gpsLat},${c.gpsLng}`;
    // With live position: Maps shows route + live traffic ETA.
    return pos
      ? `https://www.google.com/maps/dir/?api=1&origin=${pos.lat},${pos.lng}&destination=${dest}&travelmode=driving`
      : `https://www.google.com/maps?q=${dest}`;
  };

  return (
    <div className="space-y-3 p-4 pb-[calc(6.5rem+var(--bottom-chrome)+var(--safe-floor))] md:p-5 md:pb-28">
      {returningVisit && returningClient && (
        <NoSaleVisitDialog
          client={{ id: returningClient.id, gpsLat: returningClient.gpsLat ?? null, gpsLng: returningClient.gpsLng ?? null }}
          vanId={vanId}
          startedAt={returningVisit.startedAt}
          reasons={reasons}
          onExit={() => {
            closeReturningVisit();
            const href = window.location.pathname + window.location.search;
            if (offlineVisitClient && href !== returningVisit.listHref) goPage(router, returningVisit.listHref);
            setOfflineVisitClient(null);
          }}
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
          <h1 className="truncate text-lg font-black">{labels.clients} ({list.length})</h1>
          <p className="truncate text-xs opacity-60">{vanName}{sectorName ? ` · ${sectorName}` : ""}</p>
        </div>
        <ApkOnly><OnlineBadge onlineLabel={labels.online ?? "online"} offlineLabel={labels.offline ?? "offline"} /></ApkOnly>
        {!hasStarted && (
          <button
            onClick={() => goPage(router, `/${locale}/livreur/${day}/start`)}
            title={labels.startDay}
            aria-label={labels.startDay}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-(--border-default)"
          >
            <Clock size={17} />
          </button>
        )}
        <button
          onClick={() => locate()}
          disabled={locating}
          title={labels.actualiser}
          aria-label={labels.actualiser}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-(--border-default)"
        >
          <Crosshair size={16} className={cn(locating && "animate-spin")} />
        </button>
        <RefreshButton label={labels.actualiser ?? "refresh"} onLocal={() => locate()} />
        <button
          type="button"
          onClick={() => setAdding(true)}
          title={labels.newClient}
          aria-label={labels.newClient}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-(--brand-500) text-(--brand-contrast)"
        >
          <UserPlus size={17} />
        </button>
      </div>
      {geoError && <p className="rounded-xl bg-red-500/10 p-2 text-xs font-bold text-red-500">{labels.geoDenied}</p>}

      {!hasTournee && (
        <p className="rounded-xl bg-amber-500/10 p-2.5 text-xs font-bold text-amber-600">{labels.noTournee}</p>
      )}

      {tours.length >= 2 && (
        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label={(labels.tourOf ?? "").replace("{n}", "").trim()}>
          {tours.map((tr, i) => {
            const on = tr.id === tourId;
            return (
              <button
                key={tr.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => !on && goPage(router, `/${locale}/livreur/${day}?tour=${tr.id}`)}
                className={cn(
                  "flex h-12 shrink-0 items-center gap-2 rounded-2xl px-3.5 text-sm font-black transition-all active:scale-95",
                  on ? "bg-gradient-brand text-(--brand-contrast) shadow" : "border border-(--border-default) bg-(--bg-overlay)"
                )}
              >
                <span className={cn("flex h-7 w-7 items-center justify-center rounded-lg text-xs", on ? "bg-white/25" : "bg-(--bg-sunken)")}>{String.fromCharCode(65 + i)}</span>
                <span className="max-w-[9rem] truncate">{tr.secteurName ?? `#${i + 1}`}</span>
                <span className="tabular-nums opacity-70">({tr.stopsCount})</span>
                {tr.running && <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden />}
                {tr.done && <span aria-hidden>✓</span>}
              </button>
            );
          })}
        </div>
      )}

      <div className="sticky top-0 space-y-2">
        {days.length > 1 && (
          <div className="flex gap-1.5 overflow-x-auto pb-1" dir="ltr">
            <button
              type="button"
              onClick={() => setDayFilter("")}
              className={cn(
                "h-9 shrink-0 rounded-full px-3.5 text-xs font-black transition-colors",
                dayFilter === ""
                  ? "bg-gradient-brand text-(--brand-contrast) shadow"
                  : "border border-(--border-default) bg-(--bg-overlay)"
              )}
            >
              {labels.all ?? "all"} ({clients.length})
            </button>
            {days.map((s) => {
              const n = clients.filter((c) => (c.days ?? []).includes(s)).length;
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => setDayFilter(dayFilter === s ? "" : s)}
                  className={cn(
                    "h-9 shrink-0 rounded-full px-3.5 text-xs font-black tabular-nums transition-colors",
                    dayFilter === s
                      ? "bg-gradient-brand text-(--brand-contrast) shadow"
                      : "border border-(--border-default) bg-(--bg-overlay)"
                  )}
                >
                  {shortDay(s)} ({n})
                </button>
              );
            })}
          </div>
        )}
        {secChips.length > 1 && (
          <div className="flex gap-2 overflow-x-auto pb-1" role="tablist">
            {[["", allRows.length] as [string, number], ...secChips].map(([id, n]) => (
              <button
                key={id || "all"}
                type="button"
                role="tab"
                aria-selected={secFilter === id}
                onClick={() => setSecFilter(id)}
                className={cn(
                  "h-9 shrink-0 rounded-full px-3.5 text-xs font-black transition-colors",
                  secFilter === id ? "bg-(--brand-500) text-(--brand-contrast)" : "bg-(--bg-sunken) text-(--text-secondary)"
                )}
              >
                <span className="max-w-[10rem] truncate">{id === "" ? labels.all : secName(id)}</span>
                <span className="ms-1 tabular-nums opacity-70">({n})</span>
              </button>
            ))}
          </div>
        )}
        <Input placeholder={labels.searchClient} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="space-y-1.5">
        {[...groups.entries()].map(([gk, rows]) => (
          <div key={gk || "none"} className="space-y-1.5">
            {showHeaders && (
              <div className="sticky top-0 z-10 flex items-center gap-2 bg-(--bg-page)/95 px-1 pt-2 text-[11px] font-black text-(--text-secondary) backdrop-blur">
                <span className="truncate">{secName(gk)}</span>
                <span className="tabular-nums opacity-60">({rows.length})</span>
                <span className="h-px flex-1 bg-(--border-default)" />
              </div>
            )}
        {rows.map((c) => {
          const dist = meta(c.id);
          const url = mapsUrl(c);
          const pointed = visitedClients.has(c.id);
          // Green close · orange far · red very far (straight-line from the
          // phone's own fix — works offline). No GPS on the client = neutral.
          // Live fix first (works offline); until it lands, the saved distance
          // shown on the card drives the colour so list and colour always agree.
          const here = livePos ?? pos;
          const prox = proximityOf(
            here && c.gpsLat != null && c.gpsLng != null
              ? haversineM(here.lat, here.lng, Number(c.gpsLat), Number(c.gpsLng))
              : raw.get(c.id)?.distM ?? null
          );
          return (
            <div
              key={c.id}
              className={cn("flex w-full items-center gap-2.5 rounded-2xl border p-3", PROX_CARD[pointed ? "visited" : prox])}
            >
              <button
                onClick={() => void showDetail(c)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
              >
                <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-base font-black", pointed ? "bg-[#2563eb] text-white" : "bg-(--bg-sunken)")}>
                  {c.name.trim().charAt(0)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center text-sm font-black">
                    <ClientName name={c.name} map={false} />
                    {c.id.startsWith("pending:") && <UnsyncedBadge className="ms-1 px-1.5" />}
                    {pointed && (
                      <span className="ms-1.5 shrink-0" role="img" aria-label={tVisit("visited")} title={tVisit("visited")} data-testid="no-sale-visit-badge">📍</span>
                    )}
                    {closedState.ids.has(c.id) && (
                      <span className="ms-1.5 shrink-0 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-black text-white" data-testid="closed-badge">🔒 {labels.closedToday}</span>
                    )}
                  </span>
                  <span className="block truncate font-mono text-[11px] opacity-50" dir="ltr">{c.code}</span>
                  {dist && <span className={cn("block truncate text-[11px] font-bold", pointed ? "text-[#1d4ed8] dark:text-[#93c5fd]" : "text-(--brand-600)")}>{dist}</span>}
                </span>
              </button>
              {c.phone && !c.id.startsWith("pending:") ? (
                <a
                  href={`tel:${c.phone.replace(/[^+\d]/g, "")}`}
                  aria-label={labels.callClient ?? "call"}
                  title={labels.callClient ?? "call"}
                  onClick={(e) => e.stopPropagation()}
                  className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white", pointed ? "bg-[#2563eb]" : "bg-emerald-600")}
                >
                  <Phone size={17} />
                </a>
              ) : null}
              {url && online ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="GPS"
                  onClick={(e) => e.stopPropagation()}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-(--brand-500)/10 text-(--brand-600)"
                >
                  <Navigation size={17} />
                </a>
              ) : (
                <span className="shrink-0 font-black opacity-40">‹</span>
              )}
            </div>
          );
        })}
          </div>
        ))}
        {list.length === 0 && <p className="text-center text-sm opacity-60">{labels.empty}</p>}
      </div>

      <div className="gw-bottom-bar gw-continue">
        <button type="button" onClick={() => goPage(router, `/${locale}/livreur/${day}/dashboard`)}>
          <span>{labels.skip}</span>
          <ArrowRight size={20} className="shrink-0 rtl:rotate-180" />
        </button>
      </div>

      {/* New client — popup form, no page navigation. */}
      <Modal open={adding} onClose={() => setAdding(false)} title={labels.newClient ?? ""} icon={<UserPlus size={18} />} width="sm">
        <NewClient
          locale={locale}
          day={day}
          companyId={companyId}
          wilayas={refs.wilayas}
          secteurs={refs.secteurs}
          labels={labels}
          areaScope={areaScope}
          defaultSecteurId={tourSecteurId}
          embedded
          onCreated={() => void reloadPending()}
          onClose={() => setAdding(false)}
        />
      </Modal>

      {/* Client detail card — QR + phone + GPS + balance, all on-device. */}
      <Modal open={detailFor !== null} onClose={closeClientDetails} title={detailFor?.name ?? ""} subtitle={detailFor?.code ?? ""} icon={<QrCode size={18} />}>
        {detailFor && (
          <div className="space-y-3">
            <div className="flex flex-col items-center gap-1">
              {qrImg ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={qrImg} alt={detailFor.code} className="h-48 w-48 rounded-xl bg-white p-2" />
              ) : (
                <p className="py-8 text-sm opacity-60">…</p>
              )}
              <p className="font-mono text-sm font-black tabular-nums" dir="ltr">
                {detailFor.code}
                {detailFor.id.startsWith("pending:") && <UnsyncedBadge className="ms-1 px-1.5" />}
              </p>
              {detailTier && (
                <p className="rounded-full bg-(--bg-sunken) px-3 py-1 text-xs font-black opacity-80">{detailTier}</p>
              )}
            </div>
            <div className="space-y-1.5">
              {detailFor.phone ? (
                <a
                  href={`tel:${detailFor.phone.replace(/[^+\d]/g, "")}`}
                  dir="ltr"
                  className="flex items-center gap-2.5 rounded-xl bg-(--bg-sunken) px-3 py-2.5 text-sm font-black"
                >
                  <Phone size={16} className="shrink-0 text-(--brand-600)" />
                  <bdi>{detailFor.phone}</bdi>
                </a>
              ) : null}
              <div className="flex items-center gap-2.5 rounded-xl bg-(--bg-sunken) px-3 py-2.5 text-sm font-black">
                <Banknote size={16} className="shrink-0 text-(--brand-600)" />
                <span dir="ltr">{dzMoney(Number(detailFor.balance ?? 0))}</span>
              </div>
              {detailFor.gpsLat != null && detailFor.gpsLng != null ? (
                <div className="flex items-center gap-2.5 rounded-xl bg-(--bg-sunken) px-3 py-2.5 text-sm font-bold">
                  <MapPin size={16} className="shrink-0 text-(--brand-600)" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs tabular-nums" dir="ltr">
                    {detailFor.gpsLat}, {detailFor.gpsLng}
                  </span>
                  {online && mapsUrl(detailFor) ? (
                    <a
                      href={mapsUrl(detailFor) as string}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="GPS"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-(--brand-500)/10 text-(--brand-600)"
                    >
                      <Navigation size={15} />
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="space-y-2 border-t border-(--border-default) pt-3">
              <CustomerVisitActions
                canTrade={hasStarted || role === "Admin"}
                onSale={canSell(role) ? () => openDetailsAction("vente") : undefined}
                onOrder={() => openDetailsAction("commande")}
                onVisit={() => {
                  const visit = currentCustomerVisit(day, detailFor.id) ?? startCustomerVisit(locale, day, detailFor.id, true);
                  setOfflineVisitClient(detailFor);
                  setDetailFor(null);
                  setQrImg("");
                  setReturningVisit(visit);
                }}
                onCancel={() => {
                  setDetailFor(null);
                  setQrImg("");
                  if (new URLSearchParams(window.location.search).get("offlineClient") !== detailFor.id) return;
                  const visit = currentCustomerVisit(day, detailFor.id);
                  if (visit) {
                    closeReturningVisit();
                    goPage(router, visit.listHref);
                  }
                }}
              />
              <div className={cn("grid items-start gap-2", online ? "grid-cols-2" : "grid-cols-1")}>
                {online && (
                  <Button onClick={() => openDetailsAction()} variant="secondary" data-testid="view-client" className="h-12 gap-2">
                    <Eye size={18} aria-hidden="true" /> {labels.viewClient}
                  </Button>
                )}
                <ClosedShopButton
                  client={detailFor}
                  closed={closedState.ids.has(detailFor.id)}
                  canReport={hasStarted || role === "Admin"}
                  labels={labels}
                  onSaved={(id) => closedState.add(id)}
                />
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
