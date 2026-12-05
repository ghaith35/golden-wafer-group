"use client";

import { EmptyState } from "@/components/motion/EmptyState";
import { Inbox } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bus, Check, ChevronLeft, ChevronRight, ClipboardList, Plus, Search, Store, Wallet, WifiOff, X } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { OrderGroups } from "./OrderGroups";
import { KpiCard } from "@/components/ui/Card";
import { SaleDocForm } from "../sales/SaleDocForm";
import { SaleActions, type SaleDetail } from "../sales/[id]/SaleActions";
import type { SaleFormData } from "../sales/saleRefs";
import { dzMoney, fmtDT } from "@/lib/format";
import { compareNatural } from "@/lib/sort";
import { getUnsyncedDocKeys } from "@/lib/sync/client";
import { cn } from "@/lib/utils";
import { useSyncedState } from "@/lib/data-sync";
import { ClientName } from "@/components/clients/ClientName";
import { matchClient } from "@/lib/clients/display";

type Row = {
  id: string;
  number: string;
  status: string;
  total: unknown;
  date: unknown;
  channel: string;
  client: { name: string; code: string; gpsLat?: number | string | null; gpsLng?: number | string | null } | null;
  location: { id: string; name: string; kind: string } | null;
  createdBy: { id: string; fullName: string; username: string } | null;
  _count: { lines: number };
};

const num = (v: number) => dzMoney(v);

export function CommandesClient({
  locale,
  year,
  month,
  years,
  months,
  rows: initial,
  formData,
  formLabels,
  labels,
  detailLabels,
  groupLabels,
}: {
  locale: string;
  year: number;
  month: number;
  years: number[];
  months: number[];
  rows: Row[];
  formData: SaleFormData;
  formLabels: Record<string, string>;
  labels: Record<string, string>;
  detailLabels: Record<string, string>;
  groupLabels: Record<string, string>;
}) {
  const router = useRouter();
  const [rows, setRows] = useSyncedState(initial);
  const [unsynced, setUnsynced] = useState<Set<string>>(new Set());
  useEffect(() => {
    let on = true;
    const load = () => {
      getUnsyncedDocKeys().then((s) => {
        if (on) setUnsynced(s);
      }).catch(() => {});
    };
    load();
    window.addEventListener("online", load);
    window.addEventListener("focus", load);
    return () => {
      on = false;
      window.removeEventListener("online", load);
      window.removeEventListener("focus", load);
    };
  }, []);
  const [q, setQ] = useState("");
  const [fStatus, setFStatus] = useState("");
  const [fVan, setFVan] = useState("");
  const [creating, setCreating] = useState(false);
  const [desktopDetail, setDesktopDetail] = useState(false);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 64rem)");
    const update = () => setDesktopDetail(desktop.matches);
    update();
    desktop.addEventListener("change", update);
    return () => desktop.removeEventListener("change", update);
  }, []);
  const detailRequest = useRef<AbortController | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  /// Bulk selection — DRAFT (untouched/new) orders only.
  const [sel, setSel] = useState<Set<string>>(new Set());

  const vans = useMemo(() => {
    const agg = new Map<string, { count: number; total: number }>();
    for (const r of rows) {
      if (!r.location) continue;
      const e = agg.get(r.location.id) ?? { count: 0, total: 0 };
      e.count += 1;
      e.total += Number(r.total);
      agg.set(r.location.id, e);
    }
    return (formData.locations as Array<{ id: string; name: string; kind?: string }>)
      .map((l) => ({
        id: l.id,
        name: l.name,
        kind: l.kind ?? "",
        count: agg.get(l.id)?.count ?? 0,
        total: agg.get(l.id)?.total ?? 0,
      }))
      .sort((a, b) =>
        a.kind === b.kind ? compareNatural(a.name, b.name, locale) : a.kind === "VAN" ? -1 : 1
      );
  }, [rows, formData.locations, locale]);

  function goSeason(y: number, m: number) {
    router.push(`/${locale}/commandes?year=${y}&month=${m}`);
  }

  const monthName = (m: number) => {
    try {
      return new Date(year, m - 1, 1).toLocaleDateString(locale, { month: "long" });
    } catch {
      return String(m);
    }
  };

  const visible = rows.filter(
    (r) =>
      (!fStatus || r.status === fStatus) &&
      (!fVan || r.location?.id === fVan) &&
      (!q || r.number.includes(q) || matchClient(q, r.client ?? {}))
  );

  async function select(id: string) {
    detailRequest.current?.abort();
    const request = new AbortController();
    detailRequest.current = request;
    setSelectedId(id);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/sales/${id}`, { cache: "no-store", signal: request.signal });
      if (res.ok) {
        const d = await res.json().catch(() => null);
        if (!request.signal.aborted && d?.id) setDetail(d);
      }
    } catch { /* offline or dismissed */ } finally {
      if (!request.signal.aborted) setDetailLoading(false);
    }
  }

  useEffect(() => {
    detailRequest.current?.abort();
    setDetailLoading(false);
    setSelectedId(null);
    setDetail(null);
    setSel(new Set());
  }, [fVan, fStatus]);

  /// Drop selected ids that are no longer visible drafts (confirmed/cancelled/deleted).
  useEffect(() => {
    setSel((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(rows.filter((r) => r.status === "DRAFT").map((r) => r.id));
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  /// After an inline action: refresh detail + patch the sidebar row.
  async function detailChanged(newId?: string) {
    const id = newId ?? selectedId;
    if (!id) return;
    if (newId && newId !== selectedId) setSelectedId(newId);
    try {
      const res = await fetch(`/api/sales/${id}`, { cache: "no-store" });
      if (res.ok) {
        const d = await res.json().catch(() => null);
        if (!d || !d.id) return;
        setDetail(d);
        setRows((prev) =>
          prev.map((r) => (r.id === d.id ? { ...r, status: d.status, total: d.total, location: d.location, channel: d.channel } : r))
        );
      }
    } catch { /* offline */ }
  }

  const stName = (s: string) =>
    s === "DRAFT" ? labels.stDraft : s === "CONFIRMED" ? labels.stConfirmed : s === "DELIVERED" ? labels.stDelivered : s === "CANCELLED" ? labels.stCancelled : s;

  const selectedRow = selectedId ? rows.find((r) => r.id === selectedId) ?? null : null;
  const closeDetail = useCallback(() => {
    detailRequest.current?.abort();
    setDetailLoading(false);
    setSelectedId(null);
    setDetail(null);
  }, []);
  const mobileTitle = [detail?.number ?? selectedRow?.number, detail?.client?.name ?? selectedRow?.client?.name]
    .filter(Boolean).join(" · ") || labels.view;
  const detailBody = detailLoading && !detail ? (
    <div className="space-y-2" aria-busy="true">
      <div className="h-28 animate-pulse rounded-2xl bg-(--bg-sunken)" />
      <div className="h-16 animate-pulse rounded-2xl bg-(--bg-sunken)" />
      <div className="h-16 animate-pulse rounded-2xl bg-(--bg-sunken)" />
      <div className="h-16 animate-pulse rounded-2xl bg-(--bg-sunken)" />
    </div>
  ) : detail ? (
    <SaleActions
      locale={locale}
      sale={detail}
      locations={formData.locations.map((l: { id: string; name: string; kind?: string; noStock?: boolean }) => ({ id: l.id, name: l.name, kind: l.kind, noStock: l.noStock }))}
      labels={detailLabels}
      onDone={(id) => {
        if (id === "__deleted__") {
          setRows((prev) => prev.filter((r) => r.id !== selectedId));
          closeDetail();
          return;
        }
        void detailChanged(id);
      }}
      formData={formData}
      formLabels={formLabels}
      canEdit
    />
  ) : (
    <div className="rounded-2xl border border-dashed border-(--border-default) p-10 text-center text-sm opacity-50">
      {labels.empty}
    </div>
  );

  const statusCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.status, (m.get(r.status) ?? 0) + 1);
    return m;
  }, [rows]);
  const hasFilters = q !== "" || fStatus !== "" || fVan !== "";
  const clearFilters = () => {
    setQ("");
    setFStatus("");
    setFVan("");
  };
  const ForwardChevron = locale === "ar" ? ChevronLeft : ChevronRight;
  /// Untouched/new orders in the current view — the only selectable rows.
  const newOnes = useMemo(() => visible.filter((r) => r.status === "DRAFT"), [visible]);
  const allNewSelected = newOnes.length > 0 && newOnes.every((r) => sel.has(r.id));
  const toggleOne = (id: string) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAllNew = () =>
    setSel((prev) => {
      if (newOnes.every((r) => prev.has(r.id))) {
        const next = new Set(prev);
        newOnes.forEach((r) => next.delete(r.id));
        return next;
      }
      return new Set([...prev, ...newOnes.map((r) => r.id)]);
    });
  function groupConfirmed(ids: string[]) {
    const confirmed = new Set(ids);
    setRows((previous) => previous.map((row) => confirmed.has(row.id) ? { ...row, status: "CONFIRMED" } : row));
    setSel((previous) => new Set([...previous].filter((id) => !confirmed.has(id))));
    if (selectedId && confirmed.has(selectedId)) void detailChanged();
    router.refresh();
  }
  const statusTabs = [
    ["", labels.all],
    ["DRAFT", labels.stDraft],
    ["CONFIRMED", labels.stConfirmed],
    ["DELIVERED", labels.stDelivered],
    ["CANCELLED", labels.stCancelled],
  ] as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 pb-[calc(4.5rem+env(safe-area-inset-bottom))] sm:gap-3 lg:overflow-hidden lg:pb-4">
      {/* ── KPIs: compact on phones, no overflow ── */}
      <div className="grid shrink-0 grid-cols-3 gap-1.5 sm:gap-2">
        <KpiCard
          label={labels.stDraft}
          value={String(statusCounts.get("DRAFT") ?? 0)}
          icon={<ClipboardList size={17} />}
          accent="bg-amber-500/15 text-amber-600"
          compact
          className="!p-2 sm:!p-2.5"
        />
        <KpiCard
          label={labels.stConfirmed}
          value={String(statusCounts.get("CONFIRMED") ?? 0)}
          icon={<Check size={17} />}
          accent="bg-sky-500/15 text-sky-600"
          compact
          className="!p-2 sm:!p-2.5"
        />
        <KpiCard
          label={labels.total}
          value={num(rows.reduce((s, r) => s + Number(r.total ?? 0), 0))}
          icon={<Wallet size={17} />}
          accent="bg-emerald-500/15 text-emerald-600"
          compact
          className="!p-2 sm:!p-2.5"
          valueClassName="!text-[13px] sm:!text-base"
          title={num(rows.reduce((s, r) => s + Number(r.total ?? 0), 0))}
        />
      </div>

      {/* ── Search + periods ── */}
      <div className="sticky top-[calc(60px+env(safe-area-inset-top))] z-30 shrink-0 space-y-2 rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-2 sm:p-2.5">
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 opacity-40" />
            <Input
              placeholder={labels.search}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="h-12 rounded-xl pe-9 ps-9 text-[14px]"
              inputMode="search"
              aria-label={labels.search}
            />
            {q !== "" && (
              <button
                type="button"
                onClick={() => setQ("")}
                aria-label="clear"
                className="absolute end-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-(--bg-sunken) text-(--text-secondary)"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <select
            value={year}
            onChange={(e) => goSeason(Number(e.target.value), month)}
            className="h-11 w-full rounded-xl border border-(--border-default) bg-(--bg-surface) px-3 text-[13px] font-bold outline-none focus:border-(--brand-500)"
            aria-label="year"
          >
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
          <select
            value={month}
            onChange={(e) => goSeason(year, Number(e.target.value))}
            className="h-11 w-full rounded-xl border border-(--border-default) bg-(--bg-surface) px-3 text-[13px] font-bold outline-none focus:border-(--brand-500)"
            aria-label="month"
          >
            {months.map((m) => (
              <option key={m} value={m}>{monthName(m)}</option>
            ))}
          </select>
        </div>
      </div>

      {/* ── Status pills: snap scroll on phones ── */}
      <div className="-mx-1 flex shrink-0 gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={labels.title}>
        {statusTabs.map(([s, name]) => {
          const active = fStatus === s;
          const count = s === "" ? rows.length : (statusCounts.get(s) ?? 0);
          return (
            <button
              key={s || "all"}
              role="tab"
              aria-selected={active}
              onClick={() => setFStatus(s)}
              className={cn(
                "flex min-h-10 shrink-0 snap-start items-center gap-1.5 rounded-full border px-3 py-2 text-[12px] font-black transition active:scale-95",
                active ? "border-(--brand-500) bg-(--brand-500) text-white shadow-md" : "border-(--border-default) bg-(--bg-overlay) opacity-80"
              )}
            >
              {name}
              <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", active ? "bg-white/25" : "bg-(--bg-sunken)")}>{count}</span>
            </button>
          );
        })}
      </div>

      {/* ── Vans: snap scroll chips ── */}
      <div className="-mx-1 flex shrink-0 gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <button
          onClick={() => setFVan("")}
          className={cn(
            "flex min-h-10 shrink-0 snap-start items-center gap-1.5 rounded-full border px-3 py-2 text-[12px] font-black transition active:scale-95",
            fVan === "" ? "border-(--brand-500) bg-(--brand-500)/10 text-(--brand-600)" : "border-(--border-default) bg-(--bg-overlay) opacity-70"
          )}
        >
          <Store size={13} />
          {labels.allVans}
        </button>
        {vans.map((v) => {
          const active = fVan === v.id;
          return (
            <button
              key={v.id}
              onClick={() => setFVan(active ? "" : v.id)}
              aria-pressed={active}
              title={`${v.name} · ${v.count}`}
              className={cn(
                "flex min-h-10 shrink-0 snap-start items-center gap-1.5 rounded-full border px-3 py-2 text-[12px] font-black transition active:scale-95",
                active ? "border-(--brand-500) bg-(--brand-500)/10 text-(--brand-600)" : "border-(--border-default) bg-(--bg-overlay) opacity-70"
              )}
            >
              <Bus size={13} />
              <span className="max-w-28 truncate sm:max-w-40">{v.name}</span>
              <span className="rounded-full bg-(--bg-sunken) px-1.5 text-[11px] tabular-nums">{v.count}</span>
            </button>
          );
        })}
      </div>

      {/* ── Result count + select-new + clear ── */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] font-bold text-(--text-secondary)">
        <div className="flex flex-wrap items-center gap-2">
          <span className="tabular-nums">{visible.length} / {rows.length}</span>
          <OrderGroups locale={locale} ids={[...sel]} labels={groupLabels}
            vans={formData.locations.filter((location: { kind?: string; noStock?: boolean }) => location.kind === "VAN" && !location.noStock)}
            onClear={() => setSel(new Set())} onConfirmed={groupConfirmed} />
        </div>
        <span className="flex items-center gap-2">
          {newOnes.length > 0 && (
            <label className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-dashed border-(--border-default) px-3 text-[11px] font-black">
              <input type="checkbox" className="h-4 w-4" checked={allNewSelected} onChange={toggleAllNew} aria-label={labels.selectNew} />
              {labels.selectNew}{sel.size > 0 ? ` (${sel.size})` : ""}
            </label>
          )}
          {hasFilters && (
            <button onClick={clearFilters} className="flex min-h-9 items-center gap-1 rounded-full bg-(--bg-sunken) px-3 text-[11px] font-black text-(--brand-600) active:scale-95">
              <X size={12} />
              {labels.all}
            </button>
          )}
        </span>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[340px_minmax(0,1fr)] lg:overflow-hidden">
        {/* ── Sidebar: commandes ── */}
        <div className="min-w-0 space-y-1.5 rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-1.5 sm:p-2.5 lg:h-full lg:min-h-0 lg:overflow-y-auto">
          {visible.length === 0 && <EmptyState icon={<Inbox size={30} />} title={labels.empty} className="rounded-2xl border border-dashed border-(--border-default)" />}
          {visible.map((r) => {
            const active = r.id === selectedId;
            return (
              <button
                key={r.id}
                onClick={() => void select(r.id)}
                aria-current={active}
                className={cn(
                  "group flex min-h-[72px] w-full items-center gap-2 rounded-2xl border px-3 py-3 text-start shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition active:scale-[0.99]",
                  active ? "border-(--brand-500) bg-(--brand-500)/5 ring-1 ring-(--brand-500)" : "border-(--border-default) bg-(--bg-surface) hover:border-(--brand-500)"
                )}
              >
                {r.status === "DRAFT" && (
                  <input
                    type="checkbox"
                    className="h-5 w-5 shrink-0"
                    checked={sel.has(r.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleOne(r.id)}
                    aria-label={`${labels.selectNew} ${r.number}`}
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="flex min-w-0 flex-1 items-center gap-1 text-[14px] font-bold">
                      <span className="shrink-0 font-mono tabular-nums" dir="ltr">{r.number}</span>
                      <span className="shrink-0 opacity-40">·</span>
                      <span className="min-w-0 truncate"><ClientName name={r.client?.name} lat={r.client?.gpsLat} lng={r.client?.gpsLng} /></span>
                    </span>
                    <span className="shrink-0 text-[14px] font-black tabular-nums text-(--gold-text)" dir="ltr">{num(Number(r.total))}</span>
                  </span>
                  <span className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-(--text-secondary)">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-black",
                        r.status === "DRAFT" ? "pill-amber"
                        : r.status === "CONFIRMED" ? "pill-sky"
                        : "pill-slate"
                      )}>
                        {stName(r.status)}
                      </span>
                      {unsynced.has(r.id) && (
                        <span className="flex shrink-0 items-center gap-1 rounded-full pill-amber px-1.5 py-px text-[11px] font-black">
                          <WifiOff size={11} />
                          {labels.unsynced ?? "…"}
                        </span>
                      )}
                      <span className="min-w-0 truncate" dir="auto">
                        {[r.createdBy?.fullName, r.location?.name].filter(Boolean).join(" · ")}
                      </span>
                      <span className="shrink-0 tabular-nums opacity-70"><bdi>{fmtDT(r.date as string, locale)}</bdi></span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <span className="rounded-full bg-(--bg-sunken) px-2 py-0.5 tabular-nums">{r._count.lines} {labels.lines}</span>
                      <ForwardChevron size={16} className="opacity-40 transition group-active:translate-x-0.5" />
                    </span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* ── Detail (desktop only — mobile uses the popup below) ── */}
        <div className="hidden min-w-0 space-y-3 lg:block lg:h-full lg:min-h-0 lg:overflow-y-auto lg:pb-16">
          {desktopDetail && detailBody}
        </div>
      </div>

      {sel.size === 0 && (
        <button
          type="button"
          onClick={() => setCreating(true)}
          aria-label={labels.new}
          aria-haspopup="dialog"
          title={labels.new}
          className="fixed end-4 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-40 flex h-14 min-w-14 items-center justify-center gap-2 rounded-full border border-white/40 bg-linear-to-br from-(--brand-400) to-(--brand-500) px-2 font-bold text-[#251802] shadow-[0_8px_24px_-5px_var(--brand-600),inset_0_1px_0_#ffffff66] hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--brand-600) motion-safe:transition motion-safe:hover:-translate-y-1 motion-safe:active:scale-95 sm:pe-5 md:end-6 md:bottom-6 print:hidden"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/35">
            <Plus size={22} strokeWidth={2.5} aria-hidden="true" />
          </span>
          <span className="hidden text-sm sm:inline">{labels.new}</span>
        </button>
      )}

      {/* ── Detail popup on phone (bottom-sheet) ── */}
      {!desktopDetail && (
        <Modal open={!!selectedId} onClose={closeDetail} title={mobileTitle} subtitle={labels.title} width="lg">
          {detailBody}
        </Modal>
      )}

      <Modal open={creating} onClose={() => setCreating(false)} title={labels.new} subtitle={labels.title} icon="+" width="xl">
        <SaleDocForm
          locale={locale}
          mode="order"
          clients={formData.clients}
          products={formData.products}
          units={formData.units}
          tiers={formData.tiers}
          locations={formData.locations}
          remiseEnabled={formData.settings.remiseEnabled}
          creditEnabled={formData.settings.creditSalesEnabled}
          allowPieces={formData.settings.pieceSalesEnabled}
          defaultTierId={formData.tiers[0]?.id}
          onCreated={() => { setCreating(false); router.refresh(); }}
          labels={formLabels}
        />
      </Modal>
    </div>
  );
}
