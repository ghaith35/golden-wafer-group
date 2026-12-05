"use client";

import { ClientName } from "@/components/clients/ClientName";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft, ClipboardList, LoaderCircle, Printer, RotateCcw, Share2, Truck, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { UnsyncedBadge } from "@/components/sync/UnsyncedBadge";
import { TicketView, type TicketLabels, type TicketVM } from "@/components/sales/TicketView";
import { amendDraftOrder, offlineFetch, queueOp, queueStockOp, goPage, getOutbox, getVanSnapshot, serverUnreachable, getUnsyncedDocKeys, getPendingDocs, discardOutboxOp, queueErrText, saveCachedDetail, getCachedDetail, getOrderOutbox, isDraftAmendment, type PendingDoc, type VanSnapshot } from "@/lib/sync/client";
import { canEditOwnOrders, canSell } from "@/lib/staff-permissions";
import { checkOfflineDelivery, effectiveStock, orderStockIsShort } from "@/lib/sync/offline-rules";
import type { OutboxRow } from "@/lib/sync/offline-db";
import { PdfViewer } from "@/components/sales/PdfViewer";
import { printTicketNative } from "@/lib/print-ticket";

import { dzMoney, fmtDT } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDataVersion, useSyncedState } from "@/lib/data-sync";

import { ErrText } from "@/components/ui/ErrText";
import { ReadyOrders } from "./ReadyOrders";
import { OrderDetails, type OrderDetail as Detail } from "./OrderDetails";

export type Row = {
  id: string; number: string; status: string; total: Detail["total"]; paid: Detail["paid"]; date: string;
  updatedAt?: string;
  client: { id: string; name: string; code: string; phone?: string | null; gpsLat?: number | string | null; gpsLng?: number | string | null } | null;
  _count: { lines: number };
};

/// Livreur commandes: his van's open orders. Tapping a card opens its
/// detail form right here (lines, client, totals + sell/deliver actions) —
/// never a redirect, never the admin sales page (blocked for staff).
/// The truck button on ready orders opens the same detail form.
export function VanOrdersClient({
  locale,
  day,
  vanId,
  role,
  readyOnly: serverReadyOnly,
  rows: initial,
  doneRows: initialDone,
  labels,
  ticketLabels,
  ticketLang,
  driver,
}: {
  locale: string;
  day: string;
  vanId: string;
  role: string;
  readyOnly: boolean;
  rows: Row[];
  doneRows: Row[];
  labels: Record<string, string>;
  ticketLabels: TicketLabels;
  ticketLang: "ar" | "fr";
  /// Logged-in driver: name + phone printed on every ticket.
  driver?: { fullName: string; phone: string | null } | null;
}) {
  const router = useRouter();
  const t = useTranslations("livreur");
  const tc = useTranslations("common");
  const [readyOnly, setReadyOnly] = useState(serverReadyOnly);
  const [rows, setRows] = useSyncedState(initial);
  useEffect(() => {
    setReadyOnly(serverReadyOnly || new URLSearchParams(window.location.search).get("ready") === "1");
  }, [serverReadyOnly]);
  const [doneRows, setDoneRows] = useSyncedState(initialDone);
  const [reopenArmed, setReopenArmed] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailRow, setDetailRow] = useState<Row | null>(null);
  const dataVersion = useDataVersion();
  const [shortOrderId, setShortOrderId] = useState<string | null>(null);
  const confirmedOrderId = detail?.status === "CONFIRMED" ? detail.id : null;

  useEffect(() => {
    if (!confirmedOrderId) return;
    let active = true;
    const refresh = async () => {
      const [snapshot, ops, live] = await Promise.all([
        getVanSnapshot().catch(() => null),
        getOutbox(),
        offlineFetch(`/api/vans/${vanId}/holds`, { cache: "no-store" })
          .then((response) => response.ok ? response.json() as Promise<{ holds: VanSnapshot["holds"] }> : null)
          .catch(() => null),
      ]);
      if (!active) return;
      const holds = live?.holds ?? snapshot?.holds;
      const baseline = live
        ? Object.fromEntries((live.holds ?? []).map((row) => [row.productId, Number(row.vanStock)]))
        : Object.fromEntries((snapshot?.stock ?? []).map((row) => [row.productId, Number(row.qty)]));
      const stock = effectiveStock(snapshot && {
        ...snapshot, holds, stock: Object.entries(baseline).map(([productId, qty]) => ({ productId, qty })),
      }, ops, vanId);
      setShortOrderId(holds && orderStockIsShort(holds, confirmedOrderId, snapshot ? stock : baseline) ? confirmedOrderId : null);
    };
    const load = () => { void refresh().catch(() => {}); };
    load();
    window.addEventListener("dili-outbox-changed", load);
    return () => {
      active = false;
      window.removeEventListener("dili-outbox-changed", load);
    };
  }, [vanId, confirmedOrderId, dataVersion]);

  const [detailSource, setDetailSource] = useState<"full" | "cached" | "summary">("full");
  const detailRequest = useRef<AbortController | null>(null);
  const [paid, setPaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revokeArmed, setRevokeArmed] = useState(false);
  /// Ops queued while offline (deliver/cancel): badged until synced —
  /// hydrated from the outbox on mount so previous sessions count too.
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  const [draftOps, setDraftOps] = useState<OutboxRow[]>([]);
  /// Orders created offline (still in the outbox): visible immediately,
  /// openable/printable/shareable; delivering waits for the sync (the engine
  /// can only deliver a server-side id), cancelling drops the queued op.
  const [pending, setPending] = useState<PendingDoc[]>([]);
  useEffect(() => {
    let on = true;
    const load = () => {
      getUnsyncedDocKeys().then((s) => { if (on) setQueuedIds([...s]); }).catch(() => {});
      void Promise.all([getOutbox(), getVanSnapshot()]).then(([ops, snapshot]) => {
        if (!on) return;
        const hidden = new Set(ops.filter((op) => !op.permanent && ["order-deliver", "sale-cancel"].includes(op.kind)).map((op) => op.payload.saleId));
        const hasSnapshot = serverUnreachable() && !!snapshot?.assignedOrders;
        const ready = hasSnapshot ? (snapshot?.assignedOrders ?? [])
          .filter((order) => Array.isArray(order.lines))
          .map((order) => ({ ...order, _count: { lines: order.lines.length } })) : [];
        const drafts = hasSnapshot && !readyOnly && canEditOwnOrders(role) ? snapshot?.orderDrafts : undefined;
        const draftRows = drafts?.map((order) => ({ ...order, _count: { lines: order.lines.length } }));
        setRows((previous) => {
          if (!hasSnapshot) return previous.filter((row) => !hidden.has(row.id));
          const previousDrafts = previous.filter((row) => row.status === "DRAFT");
          const draftIds = new Set(draftRows?.map((row) => row.id));
          const readyIds = new Set(ready.map((row) => row.id));
          const newerDrafts = previousDrafts.filter((row) => !draftIds.has(row.id) && !readyIds.has(row.id)
            && row.updatedAt && snapshot?.ordersSnapshotAt && row.updatedAt >= snapshot.ordersSnapshotAt);
          return [...(draftRows ? [...newerDrafts, ...draftRows] : previousDrafts), ...ready].filter((row) => !hidden.has(row.id));
        });
      }).catch(() => {});
      if (!readyOnly) {
        void Promise.all([getPendingDocs(), getOrderOutbox()]).then(([docs, ops]) => {
          if (!on) return;
          const mine = new Set(ops.filter((row) => row.kind === "order" && row.payload.locationId === vanId).map((row) => row.opId));
          setPending(docs.filter((x) => x.kind === "order" && mine.has(x.opId)));
          setDraftOps(ops.filter((row) => !row.permanent && isDraftAmendment(row)));
        }).catch(() => {});
      }
    };
    load();
    window.addEventListener("online", load);
    window.addEventListener("focus", load);
    window.addEventListener("dili-outbox-changed", load);
    return () => {
      on = false;
      window.removeEventListener("online", load);
      window.removeEventListener("focus", load);
      window.removeEventListener("dili-outbox-changed", load);
    };
  }, [readyOnly, vanId, role]);
  const [notice, setNotice] = useState<string | null>(null);
  const draftOp = detail ? draftOps.find((row) => row.payload.saleId === detail.id) : undefined;
  const canAmend = detail?.status === "DRAFT" && canEditOwnOrders(role)
    && (detail.id.startsWith("pending:") || detail.canEditDraft === true)
    && (!draftOp || (draftOp.kind === "order-draft-update" && draftOp.payload.__unsentOrder === true));
  const locallyDeleted = new Set(draftOps.filter((row) => row.kind === "order-draft-delete").map((row) => row.payload.saleId));
  const visibleRows = rows.filter((row) => !locallyDeleted.has(row.id));
  const visiblePending = pending.filter((doc) => !locallyDeleted.has(`pending:${doc.opId}`));

  useEffect(() => () => detailRequest.current?.abort(), []);

  function closeDetail() {
    detailRequest.current?.abort();
    setDetail(null);
    setDetailRow(null);
    setDetailSource("full");
    setError(null);
    setRevokeArmed(false);
  }

  async function openDetail(r: Row) {
    detailRequest.current?.abort();
    setDetailRow(r);
    setDetail(null);
    setDetailSource("full");
    setRevokeArmed(false);
    setError(null);
    // Offline-created order: open from the outbox payload, no server needed.
    // The phone shows the preview it had when the order was queued.
    if (r.id.startsWith("pending:")) {
      const doc = pending.find((x) => `pending:${x.opId}` === r.id);
      if (doc) {
        setDetail({
          id: `pending:${doc.opId}`,
          number: "…",
          status: "DRAFT",
          total: doc.total,
          paid: doc.paid,
          date: new Date(doc.ts).toISOString(),
          client: doc.clientId
            ? { id: doc.clientId, name: doc.clientName ?? "…", code: doc.clientCode ?? "", phone: doc.clientPhone }
            : null,
          location: null,
          lines: doc.lines.map((l, i) => ({
            id: `pending:${doc.opId}:${i}`,
            productId: l.productId,
            qty: l.qty,
            baseQty: null,
            unitPrice: doc.total !== null || l.bonus ? l.unitPrice : null,
            lineTotal: doc.total !== null || l.bonus ? l.lineTotal : null,
            isBonus: !!l.bonus,
            product: { name: l.name },
          })),
        });
        setPaid(String(doc.paid ?? 0));
      } else {
        setError("not_found");
      }
      return;
    }
    const request = new AbortController();
    detailRequest.current = request;
    const showCached = () => {
      const cached = getCachedDetail<Detail>(r.id);
      if (cached?.id !== r.id || !Array.isArray(cached.lines)) return false;
      setDetail(cached);
      setPaid(String(Number(cached.total ?? 0)));
      setDetailSource("cached");
      return true;
    };
    try {
      const res = await offlineFetch(`/api/sales/${r.id}`, { cache: "no-store", signal: request.signal });
      const d = await res.json().catch(() => null);
      if (request.signal.aborted) return;
      if (res.ok && d?.id === r.id && Array.isArray(d.lines)) {
        setDetail(d);
        setPaid(String(Number(d.total ?? 0)));
        void saveCachedDetail(r.id, d);
      } else if (res.status < 500 || !showCached()) {
        setError(d?.error ?? "failed");
      }
    } catch {
      if (request.signal.aborted) return;
      const snapshot = await getVanSnapshot().catch(() => null);
      const draft = snapshot?.orderDrafts?.find((row) => row.id === r.id);
      const order = draft ?? snapshot?.assignedOrders?.find((row) => row.id === r.id);
      if (request.signal.aborted) return;
      const detailCached = getCachedDetail<Detail>(r.id);
      if (order && Array.isArray(order.lines) && order.lines.length
        && (!detailCached?.updatedAt || order.updatedAt >= detailCached.updatedAt)) {
        const cached = (draft ?? { ...order, location: null }) as Detail;
        setDetail(cached);
        setPaid(String(Number(order.total ?? 0)));
        setDetailSource("cached");
        return;
      }
      if (showCached()) return;
      if (r.status !== "CONFIRMED") {
        setError(labels.offline ?? "offline");
        return;
      }
      // The list retains enough information to queue a delivery offline.
      setDetail({
        id: r.id, number: r.number, status: r.status, total: r.total, paid: r.paid, date: r.date,
        client: r.client ? { ...r.client, phone: r.client.phone ?? null } : null,
        location: null,
        lines: [],
      });
      setPaid(String(Number(r.total ?? 0)));
      setDetailSource("summary");
    }
  }

  const [printing, setPrinting] = useState(false);
  const [ticketCo, setTicketCo] = useState<{ company: { name: string; phone?: string | null; address?: string | null; rc?: string | null; nif?: string | null; nis?: string | null; logoUrl?: string | null; ticketLogo?: string | null }; width: "80"; currency: string } | null>(null);
  const [ticketQr, setTicketQr] = useState<string | null>(null);
  /// Share feedback inside the print preview (clipboard fallback notice).
  const [sharedMsg, setSharedMsg] = useState<string | null>(null);

  async function openPrint(from?: Detail | null) {
    const src = from ?? detail;
    if (!src) return;
    setPrinting(true);
    setSharedMsg(null);
    try {
      const res = await fetch("/api/settings/public", { cache: "no-store" });
      const d = await res.json().catch(() => null);
      if (d) {
        setTicketCo({
          company: d.company ?? { name: "" },
          width: "80",
          currency: d.currency ?? "DZD",
        });
      }
    } catch {
      const snapshot = await getVanSnapshot().catch(() => null);
      if (snapshot?.company) setTicketCo({ company: snapshot.company, width: "80", currency: "DZD" });
    }
    // Queued docs have no server number yet — skip the QR, not the print.
    if (src.number === "…") {
      setTicketQr(null);
      return;
    }
    try {
      const { default: QRCode } = await import("qrcode");
      const url = await QRCode.toDataURL(
        JSON.stringify({ app: "distribuili", type: "order", n: src.number }),
        { margin: 1, width: 160 }
      );
      setTicketQr(url);
    } catch { /* no QR */ }
  }

  function printTicket(from?: Detail | null): TicketVM | null {
    const src = from ?? detail;
    if (!src) return null;
    return {
      number: src.number,
      date: String(src.date ?? new Date().toISOString()),
      total: src.total ?? 0,
      paid: Number(src.paid ?? 0),
      remise: Number(src.remise ?? 0),
      oldDebt: null,
      newDebt: null,
      client: src.client ? { name: src.client.name, code: src.client.code, phone: src.client.phone, tierName: src.tier?.name ?? null } : null,
      location: src.location ? { name: src.location.name } : null,
      seller: driver?.fullName ?? null,
      sellerPhone: driver?.phone ?? null,
      lines: src.lines.map((l) => ({
        name: l.product?.name ?? "",
        qty: l.qty ?? 0,
        baseQty: l.baseQty,
        unitPrice: l.unitPrice ?? 0,
        lineTotal: l.lineTotal ?? 0,
        bonus: !!l.isBonus,
      })),
    };
  }

  async function doPrint() {
    // Native APK first: system print dialog with printer selection
    // (window.print() is a no-op inside the WebView).
    const t = printTicket();
    if (t) {
      const res = await printTicketNative({
        ticket: t,
        company: { name: ticketCo?.company.name ?? "", phone: ticketCo?.company.phone ?? null, address: ticketCo?.company.address ?? null, rc: ticketCo?.company.rc ?? null, nif: ticketCo?.company.nif ?? null, nis: ticketCo?.company.nis ?? null, logoUrl: ticketCo?.company.logoUrl ?? null, ticketLogo: ticketCo?.company.ticketLogo },
        width: ticketCo?.width ?? "80",
        labels: ticketLabels,
        lang: ticketLang,
        qrDataUrl: ticketQr,
      });
      if (res.ok) return;
      // APK but the dialog didn't open (old shell, no print service…):
      // window.print below is a no-op there — say so loudly (with the
      // reason) instead of a dead button.
      try {
        const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
        if (cap?.isNativePlatform?.()) {
          setSharedMsg(`${ticketLabels.printFail ?? "print failed"} (${res.reason})`);
          return;
        }
      } catch { /* fall through to window.print */ }
    }
    document.body.classList.add("ticket-printing");
    const done = () => document.body.classList.remove("ticket-printing");
    window.addEventListener("afterprint", done, { once: true });
    window.setTimeout(done, 2500);
    window.print();
  }

  /// Share opens the in-app PDF viewer (A4 sheet, offline): the driver
  /// sees the facture, then shares/saves the real PDF from inside it.
  const [pdfView, setPdfView] = useState(false);

  async function removeDraft() {
    if (!detail || !canAmend || busy) return;
    if (!revokeArmed) {
      setRevokeArmed(true);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const pendingId = detail.id.startsWith("pending:");
      const result = await amendDraftOrder(detail.id, pendingId ? null : detail.updatedAt ?? null);
      closeDetail();
      if (!result.queued) {
        if (pendingId) setPending((prev) => prev.filter((doc) => `pending:${doc.opId}` !== detail.id));
        else {
          setRows((prev) => prev.filter((row) => row.id !== detail.id));
          router.refresh();
        }
      }
      setNotice(result.queued ? labels.queuedOk : labels.discarded);
    } catch (e) {
      setRevokeArmed(false);
      const code = e instanceof Error ? e.message : "failed";
      setError(code);
      if (code === "order_draft_locked" || code === "order_draft_changed" || code === "not_found") {
        setDetail({ ...detail, canEditDraft: false });
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  async function revokeOrder() {
    if (!detail || busy) return;
    // Role gate (buttons already hide this): Vendeur may only discard his
    // own pending orders, never cancel synced docs.
    if (!canSell(role) && !detail.id.startsWith("pending:")) return;
    if (!revokeArmed) {
      setRevokeArmed(true);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    // Offline-created order: no server row exists — drop the queued op
    // instead of queueing a cancellation the engine couldn't resolve.
    if (detail.id.startsWith("pending:")) {
      try {
        await discardOutboxOp(detail.id.slice("pending:".length));
        const goneId = detail.id;
        closeDetail();
        setPending((prev) => prev.filter((x) => `pending:${x.opId}` !== goneId));
        setNotice(labels.discarded ?? "deleted ✓");
      } catch {
        setError(labels.offline ?? "offline");
      } finally {
        setBusy(false);
      }
      return;
    }
    const orderVersion = detail.updatedAt ?? detailRow?.updatedAt;
    try {
      const res = await offlineFetch(`/api/sales/${detail.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", orderVersion }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) {
        setError(d?.error ?? "failed");
        return;
      }
      const goneId = detail.id;
      closeDetail();
      setRows((prev) => prev.filter((x) => x.id !== goneId));
      router.refresh();
    } catch {
      // Offline: queue the cancellation.
      try {
        await queueOp("sale-cancel", { saleId: detail.id, orderVersion });
        const goneId = detail.id;
        closeDetail();
        setRows((prev) => prev.filter((x) => x.id !== goneId));
        setQueuedIds((prev) => (prev.includes(goneId) ? prev : [...prev, goneId]));
        setNotice(labels.queuedOk ?? "queued");
      } catch (e) {
        setError(queueErrText(labels, e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelivery() {
    if (detail?.status !== "CONFIRMED" || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    // The input includes any advance. The API takes only the new payment.
    const alreadyPaid = Number(detail.paid ?? 0);
    const extra = Math.max(0, Number(paid) - alreadyPaid);
    const orderVersion = detail.updatedAt ?? detailRow?.updatedAt;
    try {
      const res = await offlineFetch(`/api/sales/${detail.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "deliver",
          locationId: vanId,
          paid: extra,
          orderVersion,
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) {
        setError(d?.error ?? "failed");
        return;
      }
      setRows((prev) => prev.filter((x) => x.id !== detail.id));
      let delivered: Detail = { ...detail, status: "DELIVERED", paid: alreadyPaid + extra };
      let hasLines = detailSource !== "summary";
      try {
        const response = await offlineFetch(`/api/sales/${detail.id}`, { cache: "no-store" });
        const updated = await response.json().catch(() => null);
        if (response.ok && updated?.id === detail.id && Array.isArray(updated.lines)) {
          delivered = updated;
          hasLines = true;
        }
      } catch { /* display the confirmed delivery using the current order data */ }
      setDetail(delivered);
      router.refresh();
      if (hasLines) {
        setDetailSource("full");
        void saveCachedDetail(delivered.id, delivered);
        await openPrint(delivered);
      }
    } catch {
      // Offline: queue the delivery (+ cash), no facture popup until sync.
      try {
        const stockError = await queueStockOp(
          "order-deliver",
          { saleId: detail.id, locationId: vanId, paid: extra, orderVersion },
          (snapshot, ops) => checkOfflineDelivery(snapshot, ops, vanId, detail.id),
        );
        if (stockError) {
          setError(stockError);
          return;
        }
        const doneId = detail.id;
        closeDetail();
        setRows((prev) => prev.filter((x) => x.id !== doneId));
        setQueuedIds((prev) => (prev.includes(doneId) ? prev : [...prev, doneId]));
        setNotice(labels.queuedOk ?? "queued");
      } catch (e) {
        setError(queueErrText(labels, e));
      }
    } finally {
      setBusy(false);
    }
  }
  async function reopen(id: string) {
    if (!canSell(role)) return;
    if (reopenArmed !== id) {
      setReopenArmed(id);
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await offlineFetch(`/api/sales/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reopen" }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) {
        setError(d?.error ?? "failed");
        return;
      }
      const back = doneRows.find((x) => x.id === id);
      setReopenArmed(null);
      if (back) {
        setDoneRows((prev) => prev.filter((x) => x.id !== id));
        setRows((prev) => [{ ...back, status: "CONFIRMED" }, ...prev]);
      }
      router.refresh();
    } catch {
      // Offline: queue the reopen, move it back locally.
      try {
        await queueOp("sale-reopen", { saleId: id });
        const back = doneRows.find((x) => x.id === id);
        setReopenArmed(null);
        if (back) {
          setDoneRows((prev) => prev.filter((x) => x.id !== id));
          setRows((prev) => [{ ...back, status: "CONFIRMED" }, ...prev]);
        }
        setQueuedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
        setNotice(labels.queuedOk ?? "queued");
      } catch (e) {
        setError(queueErrText(labels, e));
      }
    } finally {
      setBusy(false);
    }
  }

  const rowCard = (r: Row, isDone: boolean) => (
    <div
      key={r.id}
      className="flex items-center gap-2 rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-3"
    >
      <button
        type="button"
        onClick={() => void openDetail(r)}
        data-testid="view-doc"
        className="flex min-w-0 flex-1 items-center gap-2 text-start"
      >
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1 text-sm font-black">
            <span className="shrink-0">{r.status === "CONFIRMED" ? "📦 " : r.status === "DELIVERED" ? "✓ " : ""}{r.number} ·</span>
            <ClientName name={r.client?.name} lat={r.client?.gpsLat} lng={r.client?.gpsLng} />
            {(queuedIds.includes(r.id) || r.id.startsWith("pending:")) && <UnsyncedBadge className="ms-1 px-1.5" />}
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-[11px] opacity-60">
            <span className={cn(
              "rounded-full px-1.5 py-px text-[10px] font-black",
              r.status === "DRAFT" ? "bg-amber-500/10 text-amber-600" : r.status === "DELIVERED" ? "bg-emerald-500/15 text-emerald-600" : "bg-sky-500/10 text-sky-600"
            )}>
              {r.status}
            </span>
            <span className="tabular-nums">{r._count.lines}</span>
            <span className="tabular-nums opacity-80">{fmtDT(r.date as string, locale)}</span>
          </div>
        </div>
        <div className="shrink-0 text-sm font-black tabular-nums" dir="ltr">{r.total == null ? "…" : dzMoney(Number(r.total))}</div>
      </button>
      {!isDone && r.status === "CONFIRMED" && (
        <button
          type="button"
          aria-label={labels.deliver}
          onClick={() => void openDetail(r)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600"
        >
          <Truck size={17} />
        </button>
      )}
      {isDone && canSell(role) && (
        <button
          type="button"
          aria-label={labels.delivered}
          onClick={() => void reopen(r.id)}
          disabled={busy}
          className={cn(
            "flex h-11 shrink-0 items-center justify-center gap-1 rounded-xl px-2 text-xs font-black",
            reopenArmed === r.id ? "bg-red-500/15 text-red-500" : "bg-(--bg-sunken) opacity-70"
          )}
        >
          <RotateCcw size={15} />
          {reopenArmed === r.id ? "؟" : ""}
        </button>
      )}
    </div>
  );

  return (
    <div className={cn("space-y-3 p-4 md:p-5", readyOnly ? "mx-auto max-w-3xl pb-[calc(2rem+var(--bottom-chrome)+var(--safe-floor))]" : "pb-8")}>
      {readyOnly ? (
        <ReadyOrders
          rows={rows.filter((row) => row.status === "CONFIRMED")}
          queuedIds={queuedIds}
          onBack={() => goPage(router, `/${locale}/livreur/${day}/dashboard`)}
          onOpen={(row) => void openDetail(row)}
        />
      ) : (
        <>
          <div className="flex items-center gap-2">
            <button
              aria-label="back"
              onClick={() => goPage(router, `/${locale}/livreur/${day}/dashboard`)}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-(--border-default)"
            >
              <ArrowLeft size={18} className="rtl:rotate-180" />
            </button>
            <h1 className="text-lg font-black">{labels.title ?? labels.commandes} ({visibleRows.length + visiblePending.length})</h1>
          </div>
          <div className="space-y-1.5">
            {visiblePending.map((doc) =>
              rowCard(
                {
                  id: `pending:${doc.opId}`,
                  number: "…",
                  status: "DRAFT",
                  total: doc.total,
                  paid: doc.paid,
                  date: new Date(doc.ts).toISOString(),
                  client: doc.clientId
                    ? { id: doc.clientId, name: doc.clientName ?? "…", code: doc.clientCode ?? "" }
                    : null,
                  _count: { lines: doc.lines.length },
                },
                false
              )
            )}
            {visibleRows.map((r) => rowCard(r, false))}
            {visibleRows.length + visiblePending.length === 0 && <p className="text-center text-sm opacity-60">{labels.empty}</p>}
          </div>
        </>
      )}
      {notice && <p className="rounded-xl bg-emerald-500/10 p-2.5 text-xs font-bold text-emerald-600">{notice}</p>}
      {error && !detailRow && !detail && <p className="rounded-lg bg-red-500/10 p-2 text-sm text-red-500"><ErrText code={error} /></p>}
      {!readyOnly && doneRows.length > 0 && (
        <>
          <h2 className="pt-2 text-sm font-black opacity-60">{labels.delivered} ({doneRows.length})</h2>
          <div className="space-y-1.5">
            {doneRows.map((r) => rowCard(r, true))}
          </div>
        </>
      )}
      <Modal
        open={detailRow !== null || detail !== null}
        onClose={closeDetail}
        title={detail?.number ?? detailRow?.number ?? ""}
        subtitle={!detail ? detailRow?.client?.name : undefined}
        icon={<ClipboardList size={18} />}
        width="lg"
        locked={busy && detail !== null}
        footer={detail && (
          <div className="space-y-2">
            {error && (
              <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-xs font-bold text-red-700 dark:text-red-300">
                <ErrText code={error} />
              </p>
            )}
            {detail.status === "CONFIRMED" && (
              <label className="flex items-center justify-between gap-3 text-xs leading-tight font-bold text-(--text-secondary)">
                <span>{t("orderCollectedTotal")}</span>
                <Input
                  type="number" min={0} step="any" value={paid}
                  onChange={(e) => setPaid(e.target.value)} dir="ltr"
                  className="w-28 shrink-0 text-center font-black tabular-nums sm:w-36"
                />
              </label>
            )}
            {canAmend && revokeArmed && <p className="text-xs font-semibold text-red-600">{labels.deleteOrderM}</p>}
            <div className="flex flex-wrap gap-2">
              {canAmend && (
                <>
                  <Button variant="secondary" data-testid="edit-order-draft" disabled={busy}
                    onClick={() => goPage(router, `/${locale}/livreur/${day}/commande?edit=${encodeURIComponent(detail.id)}`)}>
                    {labels.edit}
                  </Button>
                  <Button variant={revokeArmed ? "destructive" : "ghost"} data-testid="delete-order-draft" disabled={busy}
                    onClick={() => void removeDraft()}>
                    {labels.delete}
                  </Button>
                </>
              )}
              {((detail.status === "CONFIRMED" && canSell(role)) || (detail.status === "DRAFT" && role === "Admin")) && (
                <Button
                  variant={revokeArmed ? "destructive" : "ghost"}
                  onClick={() => void revokeOrder()}
                  disabled={busy}
                  className="px-2 text-xs"
                >
                  {revokeArmed ? `؟ ${labels.cancelOrder}` : labels.cancelOrder}
                </Button>
              )}
              <Button variant="secondary" onClick={() => void openPrint()} disabled={busy || detailSource === "summary"} data-testid="pv-print" className="gap-2">
                <Printer size={16} aria-hidden /> {labels.print}
              </Button>
              {detail.status === "CONFIRMED" && (
                <Button onClick={() => void confirmDelivery()} disabled={busy} className="ms-auto min-w-max grow gap-2 sm:grow-0">
                  <Truck size={17} aria-hidden /> {busy ? "…" : labels.deliver}
                </Button>
              )}
            </div>
          </div>
        )}
      >
        {detail ? (
          <div className="space-y-3">
            {detailSource !== "full" && (
              <p role="status" className="rounded-xl bg-amber-500/10 p-2.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                {detailSource === "cached" ? labels.staleData : t("orderOfflineSummary")}
              </p>
            )}
            {confirmedOrderId && shortOrderId === confirmedOrderId && (
              <p role="status" className="rounded-lg bg-amber-500/10 p-2 text-sm font-semibold text-amber-800 dark:text-amber-300">{t("orderStockShortage")}</p>
            )}
            <OrderDetails detail={detail} showLines={detailSource !== "summary"} />
          </div>
        ) : detailRow && (
          <div className="grid min-h-32 justify-items-center content-center gap-3 text-center">
            {error ? (
              <>
                <p role="alert" className="text-sm font-semibold text-red-700 dark:text-red-300"><ErrText code={error} /></p>
                <Button variant="secondary" onClick={() => void openDetail(detailRow)}>{t("orderRetry")}</Button>
              </>
            ) : (
              <p role="status" className="flex items-center gap-2 text-sm font-semibold text-(--text-secondary)">
                <LoaderCircle size={18} className="motion-safe:animate-spin" aria-hidden /> {tc("loading")}
              </p>
            )}
          </div>
        )}
      </Modal>
      {/* ── Order print preview (portal, like the sale ticket) ── */}
      {printing && printTicket() && typeof document !== "undefined" && createPortal(
        <div className="ticket-print-scope fixed inset-0 z-[70] overflow-y-auto bg-black/60 p-3">
          <div className="mx-auto w-fit max-w-full">
            <div className="overflow-hidden rounded-2xl bg-white shadow-2xl">
              <TicketView
                ticket={printTicket()!}
                company={ticketCo?.company ?? { name: "" }}
                width={ticketCo?.width ?? "80"}
                locale={locale}
                labels={ticketLabels}
                qrDataUrl={ticketQr}
                lang={ticketLang}
              />
            </div>
            <div className="no-print mx-auto mt-2 flex max-w-full gap-2 pb-6" style={{ width: `${ticketCo?.width ?? "80"}mm` }}>
              <Button variant="secondary" onClick={() => setPrinting(false)} className="flex-1" aria-label={labels.cancel}>
                <X size={16} />
              </Button>
              <Button variant="secondary" onClick={() => setPdfView(true)} data-testid="pv-share" className="flex-1">
                <Share2 size={16} className="me-1" />
                {ticketLabels.share}
              </Button>
              <Button onClick={doPrint} className="flex-[2]">
                <Printer size={16} className="me-1" />
                {labels.print}
              </Button>
            </div>
            {sharedMsg && (
              <div className="no-print mx-auto max-w-full pb-2 text-center text-xs font-bold text-white/90" style={{ width: `${ticketCo?.width ?? "80"}mm` }}>
                {sharedMsg}
              </div>
            )}
            {pdfView && printTicket() && (
              <PdfViewer
                ticket={printTicket()!}
                company={{ name: ticketCo?.company.name ?? "", phone: ticketCo?.company.phone ?? null, address: ticketCo?.company.address ?? null, rc: ticketCo?.company.rc ?? null, nif: ticketCo?.company.nif ?? null, nis: ticketCo?.company.nis ?? null, logoUrl: ticketCo?.company.logoUrl ?? null, ticketLogo: ticketCo?.company.ticketLogo }}
                lang={ticketLang}
                labels={ticketLabels}
                qrDataUrl={ticketQr}
                onClose={() => setPdfView(false)}
              />
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
