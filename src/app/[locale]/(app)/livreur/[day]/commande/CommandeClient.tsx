"use client";

import { currentCustomerVisit, recordVisitDocument } from "@/lib/livreur/visit-session";

import { ClientName } from "@/components/clients/ClientName";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft, ChevronDown, ChevronUp, ClipboardList, Minus, Plus, QrCode, Search, ShoppingBag, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { CameraBox } from "@/components/scan/CameraBox";
import { PriceCategoryPicker } from "@/components/sales/PriceCategoryPicker";
import { normFactor, saleUnits } from "@/components/products/UnitQty";
import { amendDraftOrder, findSavedClient, newOperationId, offlineFetch, queueOp, getVanSnapshot, getLastSync, getPendingClients, findScannedClient, serverUnreachable, goPage, saleErrText, queueErrText, getOrderOutbox, getCachedDetail, saveCachedDetail, type DraftOrderSnapshot, type VanSnapshot } from "@/lib/sync/client";
import { beepAdd, beepConfirm } from "@/lib/beep";
import { dzMoney } from "@/lib/format";
import { vanPriceForLine, mergeTiers, type QtyRung } from "@/lib/pricing";
import { cn } from "@/lib/utils";
import { matchClient } from "@/lib/clients/display";
import { DealChip, GiftLineRow, giftBodyLines, giftProductsFrom, useDealLines, useGifts, useThreePackRules } from "@/components/threepack/useThreePack";

import { ErrText } from "@/components/ui/ErrText";
type Client = { id: string; name: string; code: string; phone: string | null; gpsLat?: number | string | null; gpsLng?: number | string | null; tierId: string | null; balance: unknown };
type Prod = {
  id: string; name: string; reference: string | null;
  baseUnitId: string | null;
  salePrice: unknown;
  tierPrices: Array<{ tierId: string; price: unknown }>;
  qtyTiers?: QtyRung[];
  baseUnit: { id: string; name: string } | null;
  images: Array<{ url: string }>;
  conversions: Array<{ unitId: string; factor: unknown; unit: { name: string } }>;
};
type Line = { productId: string; unitId: string | null; qty: number; unitPrice: number; tierId?: string | null; manualPrice?: boolean; quantityPricing?: boolean; quantityBaseTierId?: string | null };

/// Livreur "طلب جديد" — like the sales flow (scan → products → qty → recap)
/// Order prices are shown without recording a payment. Lands as a DRAFT for the
/// admin to confirm (stock is only promised at confirm/deliver).
export function CommandeClient({
  locale,
  day,
  companyId,
  vanId,
  vanName,
  tourneeId,
  allowOrderEdit,
  initialEditId,
  initialClient,
  products,
  tiers,
  depotStock,
  allowPieces,
  qrRequired,
  labels,
}: {
  locale: string;
  day: string;
  companyId: string;
  vanId: string;
  vanName: string;
  tourneeId: string | null;
  allowOrderEdit: boolean;
  initialEditId: string | null;
  initialClient: Client | null;
  products: Prod[];
  tiers: Array<{ id: string; name: string }>;
  depotStock: Record<string, number>;
  allowPieces: boolean;
  /// Per-van rule (Settings → QR): must the client QR be scanned to order?
  qrRequired: boolean;
  labels: Record<string, string>;
}) {
  const router = useRouter();
  const ordersHref = `/${locale}/livreur/${day}/commandes`;
  const [editId, setEditId] = useState(initialEditId);
  const [editDraft, setEditDraft] = useState<{ id: string; version: string | null } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [originalNames, setOriginalNames] = useState<Record<string, string>>({});
  const [scanOpen, setScanOpen] = useState(!initialClient);
  const scanning = useRef(false);
  const [clientQ, setClientQ] = useState("");
  const [clientHits, setClientHits] = useState<Client[]>([]);
  const [scanError, setScanError] = useState<string | null>(null);
  const [client, setClient] = useState<Client | null>(initialClient);
  const [searchOpen, setSearchOpen] = useState(false);
  const [pq, setPq] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [manualTierId, setManualTierId] = useState<string | null | undefined>();
  const [showRecap, setShowRecap] = useState(false);
  const [notes, setNotes] = useState("");
  const [qtyFor, setQtyFor] = useState<Prod | null>(null);
  const [qtyLineIndex, setQtyLineIndex] = useState<number | null>(null);
  const [qtyPacks, setQtyPacks] = useState(1);
  const [qtyUnits, setQtyUnits] = useState(0);
  const [saving, setSaving] = useState(false);
  /// Synchronous double-tap guard.
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<null | { queued: boolean }>(null);
  const [gallery, setGallery] = useState<Prod | null>(null);
  const [gIdx, setGIdx] = useState(0);
  const [freshStock, setFreshStock] = useState<number | null>(null);
  /// Whether the qty-popup depot number is live (else: last-synced snapshot).
  const [depotLive, setDepotLive] = useState(false);
  /// Offline snapshot (first sync seeds it all): catalog + depot stock.
  const [snap, setSnap] = useState<VanSnapshot | null>(null);
  /// When that depot snapshot was taken (shown next to depot numbers).
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  useEffect(() => {
    getVanSnapshot().then(setSnap).catch(() => {});
    try {
      setSyncedAt(getLastSync());
    } catch { /* ignore */ }
    // Warm this exact page URL (query included) so back-navigation works offline.
    try {
      if (!new URLSearchParams(window.location.search).has("edit")) {
        void import("@/lib/sync/client").then((m) => m.prefetchPages([window.location.href])).catch(() => {});
      }
    } catch { /* never break the page */ }
  }, []);
  const pressTimer = useRef(0);
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    if (allowOrderEdit) setEditId(new URLSearchParams(window.location.search).get("edit") || null);
  }, [allowOrderEdit, initialEditId]);

  useEffect(() => {
    if (!editId) return;
    const controller = new AbortController();
    const id = editId;
    setScanOpen(false);
    setEditError(null);
    void (async () => {
      const ops = await getOrderOutbox();
      const amendment = ops.find((row) => row.kind === "order-draft-update" && !row.permanent && row.payload.saleId === id);
      if (amendment && amendment.payload.__unsentOrder !== true) throw new Error("order_draft_sync_pending");
      let selected: Client | null;
      let rawLines: Array<{ productId: string; unitId?: string | null; qty: string | number; unitPrice?: string | number; tierId?: string | null; bonusRuleId?: string | null; isBonus?: boolean }>;
      let draftNotes: string | null;
      let pricingMode: unknown;
      let draftTierId: unknown;
      let version: string | null = null;
      let names: Record<string, string> = {};
      if (id.startsWith("pending:")) {
        const original = ops.find((row) => row.kind === "order" && `pending:${row.opId}` === id);
        const payload = original?.payload;
        if (!payload || typeof payload.clientId !== "string" || payload.locationId !== vanId) throw new Error("order_draft_changed");
        const saved = await findSavedClient(payload.clientId).catch(() => null);
        const hint = payload.__orderClient as Client | undefined;
        selected = saved ?? (hint?.id === payload.clientId ? hint : {
          id: payload.clientId, name: "…", code: "", phone: null, tierId: null, balance: 0,
        });
        rawLines = (amendment?.payload.lines ?? payload.lines) as typeof rawLines;
        const text = amendment ? amendment.payload.notes : payload.notes;
        draftNotes = typeof text === "string" ? text : null;
        pricingMode = amendment?.payload.pricingMode ?? payload.pricingMode;
        draftTierId = amendment ? amendment.payload.tierId : payload.tierId;
      } else {
        const response = await offlineFetch(`/api/sales/${encodeURIComponent(id)}`, { cache: "no-store", signal: controller.signal }).catch(() => null);
        let draft: DraftOrderSnapshot | null = null;
        if (response) {
          if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "order_draft_changed");
          draft = await response.json() as DraftOrderSnapshot;
          void saveCachedDetail(id, draft);
        } else {
          const snapshot = await getVanSnapshot();
          const fromSync = snapshot?.orderDrafts?.find((order) => order.id === id);
          const cached = getCachedDetail<DraftOrderSnapshot>(id);
          if (!fromSync && snapshot?.orderDrafts && snapshot.ordersSnapshotAt && cached?.updatedAt
            && cached.updatedAt < snapshot.ordersSnapshotAt) throw new Error("order_draft_locked");
          draft = fromSync && (!cached || fromSync.updatedAt >= cached.updatedAt) ? fromSync : cached;
        }
        if (!draft?.canEditDraft || !draft.updatedAt || draft.location?.id !== vanId) throw new Error("order_draft_locked");
        if (amendment && amendment.payload.orderVersion !== draft.updatedAt) throw new Error("order_draft_changed");
        version = draft.updatedAt;
        selected = draft.client;
        rawLines = (amendment?.payload.lines ?? draft.lines) as typeof rawLines;
        draftNotes = amendment
          ? (typeof amendment.payload.notes === "string" ? amendment.payload.notes : null)
          : draft.notes;
        pricingMode = amendment?.payload.pricingMode ?? draft.orderPricingMode;
        draftTierId = amendment ? amendment.payload.tierId : draft.tierId;
        names = Object.fromEntries(draft.lines.map((line) => [line.productId, line.product.name]));
      }
      if (controller.signal.aborted) return;
      if (!selected || !Array.isArray(rawLines)) throw new Error("order_draft_changed");
      setClient(selected);
      setLines(rawLines.filter((line) => !(line.isBonus || line.bonusRuleId))
        .map((line) => ({ productId: line.productId, unitId: line.unitId ?? null, qty: Number(line.qty), unitPrice: Number(line.unitPrice ?? 0), tierId: line.tierId, manualPrice: true })));
      setManualTierId(pricingMode === "category" ? (typeof draftTierId === "string" ? draftTierId : null) : undefined);
      setNotes(draftNotes ?? "");
      setOriginalNames(names);
      setShowRecap(true);
      setEditDraft({ id, version });
    })().catch((e: unknown) => {
      if (!controller.signal.aborted) setEditError(e instanceof Error ? e.message : "failed");
    });
    return () => controller.abort();
  }, [editId, vanId]);

  /// Offline fallbacks from the synced snapshot (first sync seeds it all).
  const snapProds = useMemo<Prod[]>(() => {
    if (!snap) return [];
    return snap.products.map((p) => ({
      id: p.id,
      name: p.name,
      reference: p.reference,
      salePrice: p.salePrice,
      tierPrices: p.tierPrices,
      qtyTiers: p.qtyTiers,
      baseUnitId: p.baseUnit?.id ?? null,
      baseUnit: p.baseUnit,
      images: p.images.map((url) => ({ url })),
      conversions: p.conversions.map((c) => ({ unitId: c.unitId, factor: c.factor, unit: { name: c.name } })),
    }));
  }, [snap]);
  const productById = useMemo(() => new Map([...snapProds, ...products].map((p) => [p.id, p])), [snapProds, products]);
  const effProducts = products.length > 0 ? products : snapProds;
  const effTiers = mergeTiers(tiers, snap?.tiers);
  const defaultTierId = effTiers.find((tier) => tier.id === client?.tierId)?.id ?? null;
  const selectedTierId = manualTierId === undefined ? defaultTierId : manualTierId;
  const tierName = (id: string | null) => effTiers.find((tier) => tier.id === id)?.name ?? labels.tierBaseBtn;
  const price = (product: Prod, unitId: string | null, qty: number) =>
    vanPriceForLine(product, unitId, qty, manualTierId, defaultTierId);

  // 3pack: free colis appear on their own in the recap (read-only, price 0).
  // Rules: live from the server when reachable, else the synced snapshot.
  const t3 = useTranslations("threepack");
  const tpRules = useThreePackRules(snap, true);
  const giftProducts = useMemo(() => giftProductsFrom(products, snap?.products), [products, snap]);
  const gifts = useGifts(tpRules, giftProducts, lines);
  const pricedLines = lines.map((line) => {
    const product = productById.get(line.productId);
    return !product || !line.quantityPricing ? line : { ...line, ...vanPriceForLine(product, line.unitId, line.qty, undefined, line.quantityBaseTierId) };
  });
  const cartLines = useDealLines(tpRules, giftProducts, pricedLines);
  const total = cartLines.reduce((sum, line) => sum + line.qty * line.unitPrice, 0);
  const totalText = dzMoney(total, 2);
  const snapDepot = (() => {
    if (!snap?.depotStock) return null;
    const m: Record<string, number> = {};
    for (const b of snap.depotStock) m[b.productId] = Number(b.qty);
    return m;
  })();
  const depotOf = (pid: string) => depotStock[pid] ?? snapDepot?.[pid] ?? 0;

  const filteredProducts = useMemo(() => effProducts.filter(
    (p) =>
      (!pq || p.name.includes(pq) || (p.reference ?? "").includes(pq))
  ).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })), [effProducts, pq]);

  /// Manual client pick (scan not required): full list on open, typing filters.
  useEffect(() => {
    if (!scanOpen || qrRequired) return;
    const q = clientQ.trim();
    let dead = false;
    const id = window.setTimeout(() => {
      fetch(q ? `/api/clients?q=${encodeURIComponent(q)}` : "/api/clients", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((rows: Array<Client & { isActive?: boolean }>) => {
          if (!dead) setClientHits(rows.filter((c) => c.isActive !== false).slice(0, 100));
        })
        .catch(async () => {
          const pool = ((snap?.clients ?? []) as unknown as Client[]);
          let pend: Client[] = [];
          try {
            pend = (await getPendingClients()).map((p) => ({ id: `pending:${p.opId}`, name: p.name, code: p.code, phone: p.phone, tierId: p.tierId, balance: 0 }));
          } catch { /* ignore */ }
          const all = [...pend, ...pool];
          const hit = q ? all.filter((c) => matchClient(q, c)) : all;
          if (!dead) setClientHits(hit.slice(0, 100));
        });
    }, q ? 250 : 0);
    return () => { dead = true; window.clearTimeout(id); };
  }, [clientQ, scanOpen, qrRequired, snap]);

  async function onScan(text: string) {
    if (scanning.current) return;
    scanning.current = true;
    try {
      const hit = await findScannedClient(text, companyId, day);
      if (!hit) {
        setScanError(!snap && serverUnreachable() ? (labels.syncFirst ?? labels.qrNotFound ?? "not_found") : (labels.qrNotFound ?? "not_found"));
        return;
      }
      setScanError(null);
      setManualTierId(undefined);
      setClient(hit);
      setScanOpen(false);
      beepAdd();
    } finally {
      scanning.current = false;
    }
  }

  // Deep link with an unsynced client (?client=pending:<opId>).
  useEffect(() => {
    if (initialClient || new URLSearchParams(window.location.search).has("edit")) return;
    let dead = false;
    (async () => {
      try {
        const id = new URLSearchParams(window.location.search).get("client");
        if (!id) return;
        const hit = await findSavedClient(id);
        if (hit && !dead) {
          setManualTierId(undefined);
          setClient({
            id, name: hit.name, code: hit.code,
            phone: hit.phone, tierId: hit.tierId, balance: hit.balance,
          });
          setScanOpen(false);
        }
      } catch { /* stay on scan */ }
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function packOf(p: Prod) {
    return p.conversions
      .filter((c) => Number(c.factor) > 1)
      .sort((a, b) => Number(a.factor) - Number(b.factor))[0];
  }

  /// Depot snapshot age: "14:32" (or date + time when not today).
  function syncAge(): string {
    if (!syncedAt) return "";
    try {
      const d = new Date(syncedAt);
      const now = new Date();
      const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      return d.toDateString() === now.toDateString()
        ? time
        : `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${time}`;
    } catch {
      return "";
    }
  }

  function unitName(p: Prod, unitId: string | null): string {
    if (!unitId || unitId === p.baseUnitId) return p.baseUnit?.name ?? "";
    return p.conversions.find((c) => c.unitId === unitId)?.unit.name ?? "";
  }

  function openQty(p: Prod) {
    setQtyFor(p);
    const pack = packOf(p);
    const index = lines.findIndex((line) => line.productId === p.id);
    setQtyLineIndex(index >= 0 ? index : null);
    const current = lines[index];
    const pickedPack = !!pack && current?.unitId === pack.unitId;
    setQtyPacks(pickedPack ? current.qty : pack && !current ? 1 : 0);
    setQtyUnits(current ? (pickedPack ? 0 : current.qty) : pack ? 0 : 1);
    setFreshStock(null);
    setDepotLive(false);
    // Fresh depot availability (cards may be stale).
    fetch("/api/stock/depot", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d[p.id] === "number") {
          setFreshStock(Number(d[p.id]));
          setDepotLive(true);
        } else if (snapDepot && typeof snapDepot[p.id] === "number") setFreshStock(snapDepot[p.id]);
      })
      .catch(() => {
        // Offline: snapshot depot stock from the last sync.
        if (snapDepot && typeof snapDepot[p.id] === "number") setFreshStock(snapDepot[p.id]);
      });
  }

  function addQty() {
    if (!qtyFor) return;
    const p = qtyFor;
    const pack = packOf(p);
    const live = freshStock ?? depotOf(p.id);
    const avail = Math.max(0, live);
    const f = pack ? normFactor(Number(pack.factor)) : 0;
    const packs = f ? Math.min(qtyPacks, Math.floor(avail / f)) : 0;
    const units = Math.min(qtyUnits, Math.floor(avail));
    const opts = saleUnits({ ...p, conversions: p.conversions.map((c) => ({ ...c, factor: Number(c.factor) })) } as never, allowPieces);
    const line = pack && packs > 0 ? { productId: p.id, unitId: pack.unitId, qty: packs }
      : { productId: p.id, unitId: opts.some((o) => o.id === p.baseUnitId) ? p.baseUnitId : null, qty: units };
    if (line.qty <= 0) return;
    const existing = qtyLineIndex === null ? undefined : lines[qtyLineIndex];
    const quantityPricing = existing ? existing.quantityPricing === true : manualTierId === undefined;
    const tier = existing ? existing.tierId ?? null : manualTierId;
    const quantityBaseTierId = existing ? existing.quantityBaseTierId ?? null : defaultTierId;
    const priced = {
      ...line,
      quantityPricing,
      quantityBaseTierId,
      ...(!quantityPricing && existing && existing.unitId === line.unitId
        ? { unitPrice: existing.unitPrice, tierId: existing.tierId, manualPrice: existing.manualPrice }
        : vanPriceForLine(p, line.unitId, line.qty, quantityPricing ? undefined : tier, quantityBaseTierId)),
    };
    setLines((prev) => qtyLineIndex === null ? [...prev, priced] : prev.map((item, i) => i === qtyLineIndex ? priced : item));
    beepAdd();
    setQtyFor(null);
  }

  function bump(i: number, d: number) {
    setLines((prev) =>
      prev.map((l, j) => (j === i ? { ...l, qty: Math.max(0, l.qty + d) } : l)).filter((l) => l.qty > 0)
    );
  }

  async function sendRequest() {
    if (!lines.length || !client || saving || savingRef.current) return;
    if (editId && editDraft?.id !== editId) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    const giftLines = giftBodyLines(gifts);
    const changes = {
      notes: notes.trim() || null,
      pricingMode: manualTierId === undefined ? "quantity" as const : "category" as const,
      tierId: manualTierId ?? null,
      __orderTotal: Math.round(total * 100) / 100,
      lines: cartLines.map(({ productId, unitId, qty, unitPrice, tierId }) => ({ productId, unitId, qty, unitPrice, tierId, priceLocked: true })),
    };
    if (editId && editDraft) {
      try {
        const result = await amendDraftOrder(editId, editDraft.version, changes, giftLines);
        beepConfirm();
        setDone(result);
      } catch (e) {
        setError(e instanceof Error ? e.message : "failed");
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
      return;
    }
    const body = {
      ...changes,
      clientId: client.id,
      locationId: vanId,
      channel: "VAN",
      tourneeId,
      remise: 0,
      paid: 0,
      lines: [...changes.lines, ...giftLines],
    };
    const writeId = newOperationId();
    const unsent = serverUnreachable();
    try {
      if (unsent) throw new Error("server_unreachable");
      const res = await offlineFetch("/api/sales/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": writeId },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        setError(saleErrText(labels, d?.error) ?? "failed");
        return;
      }
      beepConfirm();
      recordVisitDocument(day, body.clientId);
      setDone({ queued: false });
      setLines([]);
      setNotes("");
      setManualTierId(undefined);
      setShowRecap(false);
    } catch {
      // Offline: queue the request, it syncs as a DRAFT order later.
      try {
        await queueOp("order", { ...body, __unsentOrder: unsent, __orderClient: client }, writeId);
        recordVisitDocument(day, body.clientId);
      } catch (e) {
        setError(queueErrText(labels, e));
        return;
      }
      beepConfirm();
      setDone({ queued: true });
      setLines([]);
      setNotes("");
      setManualTierId(undefined);
      setShowRecap(false);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function startPress(p: Prod) {
    window.clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => {
      if (p.images.length) {
        setGallery(p);
        setGIdx(0);
      }
    }, 500);
  }
  function endPress() {
    window.clearTimeout(pressTimer.current);
  }

  const renderToolbar = (ghost: boolean) => (
    <>
        <div className="flex items-center gap-2">
          <button
            aria-label="back"
            onClick={() => goPage(router, editId ? ordersHref : currentCustomerVisit(day, client?.id)?.clientHref ?? `/${locale}/livreur/${day}/dashboard${client ? `?client=${client.id}` : ""}`)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-(--border-default) bg-(--bg-overlay)"
          >
            <ArrowLeft size={16} className="rtl:rotate-180" />
          </button>
          <button
            onClick={() => setScanOpen(true)}
            disabled={!!editId}
            data-testid={ghost ? undefined : "scan-client"}
            className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-(--brand-500) bg-(--brand-500)/5 px-2.5 text-start disabled:opacity-80"
          >
            <QrCode size={15} className="shrink-0 text-(--brand-600)" />
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-[13px] font-black leading-none">{client ? <ClientName name={client.name} lat={client.gpsLat} lng={client.gpsLng} /> : labels.scanTitle}</span>
              <span className="block truncate font-mono text-[9px] leading-tight opacity-60" dir="ltr">{client?.code ?? labels.scanHint}</span>
            </span>
          </button>
          <button
            type="button"
            aria-label={labels.searchProduct}
            data-testid={ghost ? undefined : "order-search-toggle"}
            aria-expanded={searchOpen}
            onClick={() => {
              setShowRecap(false);
              setSearchOpen(!searchOpen);
              if (searchOpen) setPq("");
            }}
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border shadow-sm",
              searchOpen || pq ? "border-(--brand-500) bg-(--brand-500) text-(--brand-contrast)" : "border-(--border-default) bg-(--bg-overlay) text-(--brand-600)"
            )}
          >
            {searchOpen ? <X size={16} /> : <Search size={16} />}
          </button>
        </div>
        {searchOpen && (
          <div className="relative">
            <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-(--brand-600)" />
            <Input autoFocus={!ghost} tabIndex={ghost ? -1 : undefined} className="!h-9 ps-9 text-sm" placeholder={labels.searchProduct} value={pq} onChange={(e) => setPq(e.target.value)} />
          </div>
        )}
        <PriceCategoryPicker
            tiers={effTiers} selection={selectedTierId} onSelect={(tier) => setManualTierId(tier === defaultTierId ? undefined : tier)} inert={ghost}
            label={labels.tierBase} retailLabel={labels.tierBaseBtn ?? labels.tierBase ?? ""}
        />
    </>
  );

  if (editId && editDraft?.id !== editId) {
    return (
      <div className="space-y-3 p-4">
        <Button variant="secondary" onClick={() => goPage(router, ordersHref)}>{labels.commandes}</Button>
        <p role={editError ? "alert" : "status"}>{editError ? <ErrText code={editError} /> : labels.loading}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 p-4 pb-36 md:p-5 md:pb-36">
      <div aria-hidden inert className="pointer-events-none invisible -mx-4 -mt-4 space-y-1.5 px-4 pb-1.5 pt-2 md:-mx-5 md:-mt-5 md:px-5 md:pt-2">
        {renderToolbar(true)}
      </div>
      <div
        data-testid="order-toolbar"
        className="fixed start-0 end-0 top-[calc(60px_+_env(safe-area-inset-top))] z-30 space-y-1.5 bg-(--bg-page)/95 px-4 pb-1.5 pt-2 backdrop-blur md:start-[var(--gw-start,0px)] md:top-[calc(3.5rem_+_env(safe-area-inset-top))] md:px-5"
      >
        {renderToolbar(false)}
      </div>
      {!showRecap ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {filteredProducts.map((p) => {
              const img = p.images[0]?.url;
              const pack = p.conversions.filter((c) => Number(c.factor) > 1).sort((a, b) => Number(a.factor) - Number(b.factor))[0];
              const stock = depotOf(p.id);
              const f = pack ? normFactor(Number(pack.factor)) : 0;
              const whole = f ? Math.floor(stock / f) : 0;
              const rest = f ? Math.round((stock - whole * f) * 1000) / 1000 : 0;
              const picked = lines.find((line) => line.productId === p.id);
              const unitId = picked ? picked.unitId : pack?.unitId ?? p.baseUnitId;
              const shown = price(p, unitId, picked?.qty ?? 1);
              return (
                <div
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openQty(p)}
                  onTouchStart={() => startPress(p)}
                  onTouchEnd={endPress}
                  onTouchMove={endPress}
                  onMouseDown={() => startPress(p)}
                  onMouseUp={endPress}
                  onMouseLeave={endPress}
                  onKeyDown={(e) => e.key === "Enter" && openQty(p)}
                  className="overflow-hidden rounded-2xl border border-(--border-default) bg-(--bg-overlay)"
                >
                  {img ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={img} alt={p.name} className="aspect-[4/3] w-full object-cover" loading="lazy" draggable={false} />
                  ) : (
                    <div className="flex aspect-[4/3] w-full items-center justify-center bg-(--bg-sunken) text-2xl opacity-50">📦</div>
                  )}
                  <div className="space-y-1.5 p-2.5">
                    <div className="truncate text-[13px] font-bold">{p.name}</div>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                      <bdi className="text-sm font-black text-(--brand-600)">{dzMoney(shown.unitPrice, 2)}</bdi>
                      <span className="text-[10px] font-bold text-(--text-secondary)">{unitName(p, unitId)}</span>
                    </div>
                    {pack && (
                      <div className="truncate text-[11px] font-bold text-(--brand-600)">
                        1 {pack.unit.name} = <bdi>{f}</bdi> {p.baseUnit?.name ?? ""}
                      </div>
                    )}
                    <div className={cn("rounded-lg bg-(--bg-sunken) px-1.5 py-1 text-[10px] font-bold tabular-nums", stock <= 0 ? "text-red-500" : "")}>
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="opacity-60">🏭 {labels.stockDepot ?? labels.stock}{products.length === 0 && syncAge() ? ` · ${syncAge()}` : ""}</span>
                        <span><bdi>{pack ? whole : stock}</bdi> {pack ? pack.unit.name : (p.baseUnit?.name ?? "")}{pack && rest > 0 ? <> + <bdi>{rest}</bdi> {p.baseUnit?.name ?? ""}</> : null}</span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-3 rounded-2xl border border-(--brand-500)/25 bg-(--brand-500)/8 p-4">
            <span className="rounded-xl bg-(--brand-500)/12 p-2.5 text-(--brand-600)"><ClipboardList size={21} /></span>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-black">{labels.request}</h2>
              <p className="text-xs font-semibold text-(--text-secondary)">{labels.total}</p>
            </div>
            <bdi className="text-xl font-black tabular-nums" data-testid="order-recap-total">{totalText}</bdi>
          </div>
          <div className="space-y-1.5">
            {cartLines.map((l, i) => {
              const p = productById.get(l.productId);
              return (
                <div key={i} className="rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1 truncate text-[13px] font-bold">{p?.name ?? originalNames[l.productId] ?? l.productId.slice(-4)}</div>
                    <bdi className="shrink-0 text-sm font-black tabular-nums">{dzMoney(l.qty * l.unitPrice, 2)}</bdi>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] font-bold">
                    {l.tierId !== undefined && <span className="rounded-md bg-(--brand-500)/10 px-1.5 py-0.5 text-(--brand-600)">{tierName(l.tierId)}</span>}
                    <span className="rounded-md bg-(--bg-sunken) px-1.5 py-0.5">
                      <bdi>{dzMoney(l.unitPrice, 2)}</bdi> {p ? unitName(p, l.unitId) : ""}
                    </span>
                    <DealChip deal={l.deal} money={dzMoney(l.unitPrice, 2)} />
                  </div>
                  <div className="mt-1.5 flex items-center justify-end gap-2">
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={labels.remove ?? "Remove"}
                        title={labels.remove ?? "Remove"}
                        onClick={() => setLines((prev) => prev.filter((_, j) => j !== i))}
                        className="flex h-10 w-10 items-center justify-center rounded-lg text-red-500 hover:bg-red-500/10"
                      >
                        <Trash2 size={15} />
                      </button>
                      <button aria-label="-" onClick={() => bump(i, -1)} className="flex h-10 w-10 items-center justify-center rounded-lg bg-(--bg-sunken)">
                        <Minus size={15} />
                      </button>
                      <span className="w-8 text-center text-sm font-black tabular-nums">{l.qty}</span>
                      <button aria-label="+" onClick={() => bump(i, 1)} className="flex h-10 w-10 items-center justify-center rounded-lg bg-(--bg-sunken)">
                        <Plus size={15} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {gifts.map((g) => (
              <GiftLineRow
                key={`${g.ruleId}:${g.productId}`}
                gift={g}
                product={giftProducts.find((x) => x.id === g.productId)}
                freeLabel={t3("free")}
                money="0"
              />
            ))}
            {lines.length === 0 && <p className="text-center text-sm opacity-60">{labels.empty}</p>}
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.notes}</label>
            <Input value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {error && <p className="rounded-lg bg-red-500/10 p-2 text-sm text-red-500"><ErrText code={error} /></p>}
          <Button onClick={() => void sendRequest()} disabled={saving || !lines.length || !client} data-testid="send-order" className="h-12 w-full text-base">
            {saving ? "…" : `${editId ? labels.save : labels.sendRequest} · ${totalText}`}
          </Button>
        </div>
      )}

      <div className="gw-bottom-bar pointer-events-none bg-gradient-to-t from-(--bg-page) via-(--bg-page)/85 to-transparent px-3 pt-5 pb-[calc(0.75rem+var(--safe-floor))]">
        <button
          type="button"
          data-testid="order-cart-bar"
          aria-expanded={showRecap}
          onClick={() => setShowRecap((v) => !v)}
          className={cn(
            "pointer-events-auto mx-auto flex w-full max-w-xl items-center gap-3 rounded-2xl px-3 py-2.5 text-start shadow-[0_10px_28px_-8px_rgba(0,0,0,0.5)] transition-transform active:scale-[0.98]",
            lines.length ? "bg-gradient-brand text-(--brand-contrast)" : "border border-(--border-default) bg-(--bg-overlay)"
          )}
        >
          <span className={cn("relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl", lines.length ? "bg-black/15" : "bg-(--bg-sunken)")}>
            <ShoppingBag size={21} />
            <span key={lines.length} className="gw-bump absolute -end-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-black px-1 text-[11px] font-black tabular-nums text-white">{lines.length}</span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-black opacity-75">{showRecap ? labels.backToProducts : labels.request}</span>
            <bdi className="block truncate text-lg font-black leading-tight tabular-nums" data-testid="order-cart-total">{totalText}</bdi>
          </span>
          {showRecap ? <ChevronDown size={22} className="shrink-0" /> : <ChevronUp size={22} className="shrink-0" />}
        </button>
      </div>

      {/* Scan popup — locked: the request cannot start until the client QR
          is scanned (camera or gallery). */}
      <Modal open={scanOpen && !editId} onClose={() => setScanOpen(false)} title={labels.scanTitle} subtitle={vanName} icon={<QrCode size={18} />} locked={qrRequired}>
        <div className="space-y-3">
          <CameraBox
            hint={labels.scanHint}
            onDetect={(t) => { void onScan(t); }}
            labels={{
              scan: labels.scan ?? labels.scanTitle,
              gallery: labels.gallery ?? "gallery",
              qrNotFound: labels.qrNotFound ?? "qr_not_found",
              camNeedHttps: labels.camNeedHttps ?? "",
              camDenied: labels.camDenied ?? "",
              camUnsupported: labels.camUnsupported ?? "",
            }}
          />
          {!qrRequired && (
            <div className="space-y-2 rounded-2xl border border-(--border-default) p-2.5">
              <div className="text-xs font-black opacity-70">{labels.chooseClient}</div>
              <Input value={clientQ} onChange={(e) => setClientQ(e.target.value)} placeholder={labels.searchClient} />
              {clientHits.length > 0 && (
                <ul className="max-h-64 space-y-1 overflow-y-auto">
                  {clientHits.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => { setManualTierId(undefined); setClient(c); setScanError(null); setScanOpen(false); setClientQ(""); }}
                        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-(--bg-sunken) px-3 py-2 text-start text-sm font-bold hover:bg-(--brand-500)/10"
                      >
                        <span className="min-w-0 truncate">{c.name}</span>
                        <span className="shrink-0 font-mono text-[11px] opacity-60" dir="ltr">{c.code}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <Button variant="secondary" onClick={() => goPage(router, `/${locale}/livreur/${day}/dashboard`)} className="w-full">
            <ArrowLeft size={15} className="me-1 rtl:rotate-180" />
            {labels.backToDash ?? labels.backToProducts}
          </Button>
          {scanError && <p className="rounded-lg bg-red-500/10 p-2 text-xs font-bold text-red-500">{scanError}</p>}
        </div>
      </Modal>

      {/* Qty popup — centered, capped to depot availability */}
      {qtyFor && (() => {
        const pack = packOf(qtyFor);
        const live = freshStock ?? depotOf(qtyFor.id);
        const avail = Math.max(0, live);
        const f = pack ? normFactor(Number(pack.factor)) : 0;
        const packs = f ? Math.floor(avail / f) : 0;
        const rest = f ? Math.round((avail - packs * f) * 1000) / 1000 : 0;
        const maxPacks = packs;
        const maxUnits = Math.floor(avail);
        const packFull = qtyPacks >= maxPacks;
        const unitFull = qtyUnits >= maxUnits;
        const selectedPack = pack && qtyPacks > 0;
        const draftQty = selectedPack ? Math.min(qtyPacks, maxPacks) : Math.min(qtyUnits, maxUnits);
        const unitId = selectedPack ? pack.unitId : qtyFor.baseUnitId;
        const existing = qtyLineIndex === null ? undefined : lines[qtyLineIndex];
        const quantityPricing = existing ? existing.quantityPricing === true : manualTierId === undefined;
        const tier = existing ? existing.tierId ?? null : manualTierId;
        const quantityBaseTierId = existing ? existing.quantityBaseTierId ?? null : defaultTierId;
        const quote = !quantityPricing && existing && existing.unitId === unitId
          ? existing
          : vanPriceForLine(qtyFor, unitId, draftQty, quantityPricing ? undefined : tier, quantityBaseTierId);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
            <button type="button" aria-label={labels.cancel} onClick={() => setQtyFor(null)} className="absolute inset-0 bg-black/55" />
            <div className="relative max-h-[calc(var(--vh)*0.9)] w-full max-w-sm overflow-y-auto rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-4 shadow-2xl">
              <div className="mb-1 truncate text-base font-black">{qtyFor.name}</div>
              <div className={cn("mb-2 rounded-xl bg-(--bg-sunken) p-2.5", live <= 0 ? "text-red-500" : "")}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-bold opacity-60">🏭 {labels.stockDepot ?? labels.stock}{!depotLive && syncAge() ? ` · ${syncAge()}` : ""}</span>
                  <span className="text-base font-black tabular-nums"><bdi>{pack ? packs : Math.floor(avail)}</bdi> {pack ? pack.unit.name : (qtyFor.baseUnit?.name ?? "")}{pack && rest > 0 ? <> + <bdi>{rest}</bdi> {qtyFor.baseUnit?.name ?? ""}</> : null}</span>
                </div>
                {pack && (
                  <div className="mt-1 space-y-0.5 border-t border-(--border-default) pt-1 text-xs font-bold tabular-nums opacity-80">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="opacity-60">1 {pack.unit.name} =</span>
                      <span><bdi>{f}</bdi> {qtyFor.baseUnit?.name ?? ""}</span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="opacity-60">{labels.total}</span>
                      <span><bdi>{live}</bdi> {qtyFor.baseUnit?.name ?? ""}</span>
                    </div>
                  </div>
                )}
              </div>
              {pack && (
                <div className="mb-2 flex items-center justify-between rounded-xl bg-(--bg-sunken) p-3">
                  <div>
                    <div className="text-sm font-black">{pack.unit.name}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button aria-label="-" onClick={() => setQtyPacks((v) => Math.max(0, v - 1))} className="flex h-11 w-11 items-center justify-center rounded-xl border border-(--border-default)">
                      <Minus size={17} />
                    </button>
                    <span className="w-10 text-center text-xl font-black tabular-nums">{qtyPacks}</span>
                    <button aria-label="+" onClick={() => setQtyPacks((v) => Math.min(maxPacks, v + 1))} disabled={packFull} className="flex h-11 w-11 items-center justify-center rounded-xl border border-(--border-default) disabled:opacity-30">
                      <Plus size={17} />
                    </button>
                  </div>
                </div>
              )}
              {(!pack || allowPieces) && (
              <div className="flex items-center justify-between rounded-xl bg-(--bg-sunken) p-3">
                <div>
                  <div className="text-sm font-black">{labels.colis}</div>
                </div>
                <div className="flex items-center gap-2">
                  <button aria-label="-" onClick={() => setQtyUnits((v) => Math.max(0, v - 1))} className="flex h-11 w-11 items-center justify-center rounded-xl border border-(--border-default)">
                    <Minus size={17} />
                  </button>
                  <span className="w-10 text-center text-xl font-black tabular-nums">{qtyUnits}</span>
                  <button aria-label="+" onClick={() => setQtyUnits((v) => Math.min(maxUnits, v + 1))} disabled={unitFull} className="flex h-11 w-11 items-center justify-center rounded-xl border border-(--border-default) disabled:opacity-30">
                    <Plus size={17} />
                  </button>
                </div>
              </div>
              )}
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-(--brand-500)/10 p-2.5">
                <div className="text-xs font-bold">
                  {quote.tierId !== undefined && <span className="block text-(--brand-600)">{tierName(quote.tierId)}</span>}
                  <bdi>{dzMoney(quote.unitPrice, 2)}</bdi>
                </div>
                <bdi className="text-base font-black" data-testid="order-quantity-total">{dzMoney(quote.unitPrice * draftQty, 2)}</bdi>
              </div>
              <div className="mt-3 flex gap-2">
                <Button variant="secondary" onClick={() => setQtyFor(null)} className="flex-1">{labels.cancel}</Button>
                <Button onClick={addQty} disabled={qtyPacks <= 0 && qtyUnits <= 0} data-testid="qty-confirm" className="flex-[2]">{labels.confirm}</Button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Image gallery (long-press, swipe) */}
      <Modal open={gallery !== null} onClose={() => setGallery(null)} title={gallery?.name ?? ""} subtitle="" icon="🖼">
        {gallery && (
          <div
            onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
            onTouchEnd={(e) => {
              if (touchX.current == null) return;
              const dx = e.changedTouches[0].clientX - touchX.current;
              if (Math.abs(dx) > 40) {
                setGIdx((i) => (dx < 0 ? Math.min(gallery.images.length - 1, i + 1) : Math.max(0, i - 1)));
              }
              touchX.current = null;
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={gallery.images[gIdx]?.url} alt={gallery.name} className="max-h-[calc(var(--vh)*0.6)] w-full rounded-xl object-contain" />
            {gallery.images.length > 1 && (
              <div className="mt-2 flex items-center justify-center gap-1.5">
                <button aria-label="prev" onClick={() => setGIdx((i) => Math.max(0, i - 1))} className="rounded-lg bg-(--bg-sunken) px-3 py-2 font-black">‹</button>
                {gallery.images.map((_, i) => (
                  <span key={i} className={cn("h-1.5 w-1.5 rounded-full", i === gIdx ? "bg-(--brand-500)" : "bg-(--border-default)")} />
                ))}
                <button aria-label="next" onClick={() => setGIdx((i) => Math.min(gallery.images.length - 1, i + 1))} className="rounded-lg bg-(--bg-sunken) px-3 py-2 font-black">›</button>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Done → back to work */}
      <Modal open={done !== null} onClose={() => editId ? goPage(router, ordersHref) : setDone(null)} title={labels.saved} subtitle="" icon={<ClipboardList size={18} />}>
        <p className="text-xs font-bold opacity-60">{done?.queued ? labels.orderQueued : editId ? labels.saved : labels.orderSaved}</p>
        <div className="mt-2 flex gap-2">
          {!editId && <Button variant="secondary" onClick={() => setDone(null)} className="flex-1">{labels.request}</Button>}
          <Button onClick={() => goPage(router, ordersHref)} className="flex-[2]">{labels.commandes}</Button>
        </div>
      </Modal>
    </div>
  );
}
