"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Banknote, Crosshair, MapPin, Pencil } from "lucide-react";
import { LegacyClientQrField } from "@/components/scan/LegacyClientQrField";
import { Button } from "@/components/ui/Button";
import { ErrText } from "@/components/ui/ErrText";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { dzMoney } from "@/lib/format";
import { getGpsFix } from "@/lib/van-gps";
import { getPendingClients, getVanSnapshot, getOutbox, queueOp, queueErrText, saleErrText, serverUnreachable, syncNow, updateOutboxPayload } from "@/lib/sync/client";
import { checkOfflineClientUpdate } from "@/lib/sync/offline-rules";
import { cn } from "@/lib/utils";

export type CustomerEditRefs = {
  wilayas: Array<{ code: number; nameAr: string; nameFr: string }>;
  secteurs: Array<{ id: string; name: string; wilayaCode: number }>;
  tiers: Array<{ id: string; name: string }>;
};

type EditableCustomer = {
  id: string; name: string; phone: string | null; address: string | null; activity: string | null;
  gpsLat: number | null; gpsLng: number | null; balance: number;
  tierId: string | null; wilayaCode: number | null; secteurId: string | null; legacyQr?: string | null;
};

export function CustomerAccountActions({ client, collectorId, locale, day, refs, onUpdated }: {
  collectorId?: string;
  client: EditableCustomer; locale: string; day: string; refs: CustomerEditRefs;
  onUpdated: (patch: Record<string, unknown>) => void;
}) {
  const router = useRouter();
  const t = useTranslations("livreur");
  const labels = {
    clientName: t("clientName"), phoneOpt: t("phoneOpt"), addressOpt: t("addressOpt"),
    activityOpt: t("activityOpt"), wilayaOpt: t("wilayaOpt"), secteurOpt: t("secteurOpt"),
    tierOpt: t("tierOpt"), useGps: t("useGps"), cancel: t("cancel"), confirm: t("confirm"),
    errSaveFailed: t("errSaveFailed"), queuedOk: t("queuedOk"), clientUpdated: t("clientUpdated"),
    errBadPhone: t("errBadPhone"), errDupPhone: t("errDupPhone"),
  };
  const [collectOpen, setCollectOpen] = useState(false);
  const [collectError, setCollectError] = useState(false);
  const collectLock = useRef(false);
  const [editLoading, setEditLoading] = useState(false);
  /// Debt collection (versement) state — reset per client.
  const [collectAmt, setCollectAmt] = useState("");
  const [collectBusy, setCollectBusy] = useState(false);
  const [collectMsg, setCollectMsg] = useState<string | null>(null);
  useEffect(() => {
    setCollectAmt("");
    setCollectMsg(null);
  }, [client.id]);
  /// Staff are 403 on /api/versements, so collection is QUEUE-ONLY by
  /// design — which is also what makes it work fully offline (engine
  /// resolves pending: client ids + attributes the till server-side).
  /// Online, flush immediately so the debt drops in seconds.
  async function doCollect() {
    if (collectLock.current) return;
    const amount = Number(collectAmt);
    if (!Number.isFinite(amount) || amount <= 0) return;
    collectLock.current = true;
    setCollectBusy(true);
    setCollectMsg(null);
    setCollectError(false);
    try {
      await queueOp("versement", {
        kind: "CLIENT_PAYMENT",
        collectorId,
        clientId: client.id,
        amount,
        date: day,
      });
      setCollectAmt("");
      setCollectMsg(labels.queuedOk ?? "queued");
      try {
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          await syncNow();
          router.refresh();
        }
      } catch {
        /* stays queued for the next sync */
      }
    } catch {
      setCollectError(true);
      setCollectMsg(labels.errSaveFailed ?? "save failed");
    } finally {
      collectLock.current = false;
      setCollectBusy(false);
    }
  }

  /// Edit-client form state (both staff roles).
  const [editOpen, setEditOpen] = useState(false);
  const [legacyQr, setLegacyQr] = useState<string | null>();
  const [legacyQrEdit, setLegacyQrEdit] = useState<string | null>();
  const [fName, setFName] = useState("");
  const [fPhone, setFPhone] = useState("");
  const [fAddress, setFAddress] = useState("");
  const [fActivity, setFActivity] = useState("");
  const [fWilaya, setFWilaya] = useState("");
  const [fSecteur, setFSecteur] = useState("");
  const [fTier, setFTier] = useState("");
  /// GPS fix captured in the edit form (null = keep the card's position).
  const [fGps, setFGps] = useState<{ lat: number; lng: number } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editMsg, setEditMsg] = useState<string | null>(null);
  const [editErr, setEditErr] = useState<string | null>(null);
  useEffect(() => {
    setEditOpen(false);
    setEditMsg(null);
    setEditErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.id]);
  /// Open the edit form: prefill from the card + snapshot, then refresh
  /// from the server when online (full row incl. secteur/activity).
  async function openEdit() {
    const c = client;
    setLegacyQr(c.legacyQr);
    setLegacyQrEdit(undefined);
    setFName(c.name ?? "");
    setFPhone(c.phone ?? "");
    setFAddress(c.address ?? "");
    setFActivity(c.activity ?? "");
    setFWilaya(c.wilayaCode == null ? "" : String(c.wilayaCode));
    setFSecteur(c.secteurId ?? "");
    setFTier(c.tierId ?? "");
    setFGps(c.gpsLat != null && c.gpsLng != null ? { lat: c.gpsLat, lng: c.gpsLng } : null);
    setEditMsg(null);
    setEditErr(null);
    setEditOpen(true);
    setEditLoading(true);
    try {
      if (c.id.startsWith("pending:")) {
        const pend = await getPendingClients().catch(() => []);
        const hit = pend.find((p) => `pending:${p.opId}` === c.id);
        if (hit) {
          const q = (hit as unknown as Record<string, unknown>);
          setFAddress(String(q.address ?? ""));
          setFActivity(String(q.activityType ?? ""));
          const w = q.wilayaCode;
          if (typeof w === "number") setFWilaya(String(w));
          if (typeof q.secteurId === "string") setFSecteur(q.secteurId);
          if (typeof q.tierId === "string") setFTier(q.tierId);
        }
        const ops = await getOutbox().catch(() => []);
        const last = [...ops].reverse().find((o) => o.kind === "client-update" && (o.payload as Record<string, unknown>)?.clientId === c.id);
        const patch = (last?.payload as Record<string, unknown> | undefined)?.patch as Record<string, unknown> | undefined;
        if (patch) {
          if (typeof patch.legacyQr === "string" || patch.legacyQr === null) setLegacyQr(patch.legacyQr);
          if (typeof patch.name === "string") setFName(patch.name);
          if (typeof patch.phone === "string") setFPhone(patch.phone);
          if (typeof patch.address === "string") setFAddress(patch.address);
          if (typeof patch.activityType === "string") setFActivity(patch.activityType);
          if (typeof patch.wilayaCode === "number") setFWilaya(String(patch.wilayaCode));
          if (typeof patch.secteurId === "string") setFSecteur(patch.secteurId);
          if (typeof patch.tierId === "string") setFTier(patch.tierId);
          if (typeof patch.gpsLat === "number" && typeof patch.gpsLng === "number") {
            setFGps({ lat: patch.gpsLat, lng: patch.gpsLng });
          }
        }
        return;
      }
      const snap = await getVanSnapshot().catch(() => null);
      const sc = (snap?.clients ?? []).find((x) => x.id === c.id) as
        | { address?: string | null; wilayaCode?: number | null; legacyQr?: string | null }
        | undefined;
      if (sc) {
        if (c.legacyQr === undefined) setLegacyQr(sc.legacyQr);
        if (sc.address) setFAddress(sc.address);
        if (sc.wilayaCode != null) setFWilaya(String(sc.wilayaCode));
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const res = await fetch(`/api/clients/${c.id}`, { cache: "no-store" });
      if (res.ok) {
        const d = await res.json().catch(() => null);
        if (d) {
          if (typeof d.legacyQr === "string" || d.legacyQr === null) setLegacyQr(d.legacyQr);
          if (typeof d.address === "string") setFAddress(d.address);
          if (typeof d.activityType === "string") setFActivity(d.activityType);
          if (d.wilayaCode != null) setFWilaya(String(d.wilayaCode));
          if (typeof d.secteurId === "string") setFSecteur(d.secteurId);
          if (typeof d.tierId === "string") setFTier(d.tierId);
        }
      }
    } catch {
      /* prefill stands */
    } finally {
      setEditLoading(false);
    }
  }
  async function captureGps() {
    if (capturing) return;
    setCapturing(true);
    try {
      const fix = await getGpsFix(0);
      if (fix) setFGps({ lat: fix.lat, lng: fix.lng });
    } finally {
      setCapturing(false);
    }
  }
  /// Save the edit: PATCH online, queue `client-update` offline, rewrite
  /// the queued create for own pending clients. Financial fields are never
  /// sent (engine whitelists driver-safe fields either way).
  async function doEdit() {
    if (editBusy || editLoading) return;
    const c = client;
    // Send-only-what-changed, and never wipe a field we never loaded:
    // address/activity/wilaya/secteur go out only when the driver set them.
    const patch: Record<string, unknown> = {};
    if (legacyQrEdit !== undefined && legacyQrEdit !== legacyQr) patch.legacyQr = legacyQrEdit;
    if (fName.trim() && fName.trim() !== c.name) patch.name = fName.trim();
    if (fPhone.trim() !== (c.phone ?? "")) patch.phone = fPhone.trim() || null;
    if (fAddress.trim() && fAddress.trim() !== c.address) patch.address = fAddress.trim();
    if (fActivity.trim() && fActivity.trim() !== c.activity) patch.activityType = fActivity.trim();
    if (fWilaya && Number(fWilaya) !== c.wilayaCode) patch.wilayaCode = Number(fWilaya);
    if (fSecteur && fSecteur !== c.secteurId) patch.secteurId = fSecteur;
    if (fTier && fTier !== (c.tierId ?? "")) patch.tierId = fTier;
    // GPS captured in the form: driver-safe field, queued offline like the
    // rest and whitelisted by the engine either way. Sent only when it
    // differs from the card (no-op saves stay empty).
    if (fGps && Number.isFinite(fGps.lat) && Number.isFinite(fGps.lng)) {
      const la = Math.round(fGps.lat * 1e6) / 1e6;
      const ln = Math.round(fGps.lng * 1e6) / 1e6;
      if (la !== c.gpsLat || ln !== c.gpsLng) {
        patch.gpsLat = la;
        patch.gpsLng = ln;
      }
    }
    if (Object.keys(patch).length === 0) {
      setEditOpen(false);
      return;
    }
    // Phone rules mirrored locally so a bad number fails fast, offline too.
    try {
      const [s, o] = await Promise.all([
        getVanSnapshot().catch(() => null),
        getOutbox().catch(() => []),
      ]);
      if (serverUnreachable() && patch.legacyQr && s?.clients.some((client) => client.id !== c.id && client.legacyQr === patch.legacyQr)) {
        setEditErr("duplicate_legacy_qr");
        return;
      }
      const check = checkOfflineClientUpdate(s, o, c.id, {
        phone: typeof patch.phone === "string" ? patch.phone : (c.phone ?? ""),
      });
      if (!check.ok) {
        setEditErr(saleErrText(labels, check.error) ?? check.error);
        return;
      }
    } catch {
      /* no snapshot yet → the server decides */
    }
    setEditBusy(true);
    setEditErr(null);
    setEditMsg(null);
    try {
      if (c.id.startsWith("pending:")) {
        const opId = c.id.slice("pending:".length);
        const ops = await getOutbox();
        const row = ops.find((o) => o.opId === opId && o.kind === "client");
        if (!row) throw new Error("gone");
        const { legacyQr, ...details } = patch;
        if (Object.keys(details).length) {
          await updateOutboxPayload(opId, { ...(row.payload as Record<string, unknown>), ...details });
        }
        if (legacyQr !== undefined) await queueOp("client-update", { clientId: c.id, patch: { legacyQr } });
        setEditOpen(false);
        setEditMsg(legacyQr !== undefined ? (labels.queuedOk ?? "saved for sync") : (labels.clientUpdated ?? "updated ✓"));
        onUpdated(patch);
        return;
      }
      let queued = false;
      try {
        const res = await fetch(`/api/clients/${c.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(patch),
        });
        if (res.status >= 500) throw new Error("server_unreachable");
        if (!res.ok) {
          const d = await res.json().catch(() => null);
          setEditErr(saleErrText(labels, String(d?.error ?? "failed")) ?? "failed");
          return;
        }
      } catch {
        // Offline (or dropped): queue the update, it applies at sync.
        await queueOp("client-update", { clientId: c.id, patch });
        queued = true;
      }
      setEditOpen(false);
      setEditMsg(queued && patch.legacyQr !== undefined ? (labels.queuedOk ?? "saved for sync") : (labels.clientUpdated ?? "updated ✓"));
      onUpdated(patch);
      router.refresh();
      try {
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          await syncNow();
          }
      } catch {
        /* stays queued for the next sync */
      }
    } catch (e) {
      setEditErr(queueErrText(labels, e));
    } finally {
      setEditBusy(false);
    }
  }

  return (
    <section className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <button type="button" onClick={() => setCollectOpen(true)} className="flex min-h-16 items-center gap-3 rounded-2xl border border-emerald-600/25 bg-emerald-600/10 p-3 text-start font-extrabold transition hover:bg-emerald-600/15 active:scale-[0.98]">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-600/15 text-emerald-700 dark:text-emerald-300"><Banknote size={19} aria-hidden="true" /></span>
          <span className="min-w-0 flex-1">{t("collect")}</span>
          <bdi className="shrink-0 text-xs tabular-nums">{dzMoney(Math.max(0, client.balance))}</bdi>
        </button>
        <button type="button" onClick={() => void openEdit()} className="flex min-h-16 items-center gap-3 rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-3 text-start font-extrabold transition hover:border-(--brand-500) active:scale-[0.98]">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-(--brand-500)/15 text-(--brand-600)"><Pencil size={18} aria-hidden="true" /></span>
          <span>{t("editClient")}</span>
        </button>
      </div>
      {editMsg && <p role="status" className="rounded-xl bg-emerald-500/10 p-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">{editMsg}</p>}

      <Modal open={collectOpen} onClose={() => setCollectOpen(false)} locked={collectBusy} title={t("collect")} icon={<Banknote size={18} />} width="sm">
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void doCollect(); }}>
          <label className="block space-y-1.5 text-sm font-bold">
            <span>{t("amount")}</span>
            <Input type="number" min={0} step="any" value={collectAmt} onChange={(event) => setCollectAmt(event.target.value)} dir="ltr" inputMode="decimal" className="text-center tabular-nums" />
          </label>
          {collectMsg && <p role={collectError ? "alert" : "status"} className={cn("rounded-xl p-2 text-xs font-bold", collectError ? "bg-red-500/10 text-red-600" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300")}>{collectMsg}</p>}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={() => setCollectOpen(false)} disabled={collectBusy} className="flex-1">{t("cancel")}</Button>
            <Button type="submit" disabled={collectBusy || !(Number(collectAmt) > 0)} className="flex-1">{collectBusy ? "…" : t("collect")}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={editOpen} onClose={() => setEditOpen(false)} locked={editBusy} title={t("editClient")} subtitle={client.name} icon={<Pencil size={18} />}>
        <fieldset disabled={editBusy || editLoading} className="min-w-0 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.clientName ?? ""}</label>
            <Input value={fName} onChange={(e) => setFName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.phoneOpt}</label>
              <Input value={fPhone} onChange={(e) => setFPhone(e.target.value)} dir="ltr" inputMode="tel" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.activityOpt}</label>
              <Input value={fActivity} onChange={(e) => setFActivity(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.addressOpt}</label>
            <Input value={fAddress} onChange={(e) => setFAddress(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.wilayaOpt}</label>
              <select
                value={fWilaya}
                onChange={(e) => { setFWilaya(e.target.value); setFSecteur(""); }}
                className="h-11 w-full rounded-lg border border-(--border-default) bg-(--bg-surface) px-2 text-sm outline-none focus:border-(--brand-500)"
              >
                <option value="">—</option>
                {refs.wilayas.map((w) => (
                  <option key={w.code} value={w.code}>{w.code} · {locale === "ar" ? w.nameAr : w.nameFr}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.secteurOpt}</label>
              <select
                value={fSecteur}
                onChange={(e) => setFSecteur(e.target.value)}
                className="h-11 w-full rounded-lg border border-(--border-default) bg-(--bg-surface) px-2 text-sm outline-none focus:border-(--brand-500)"
              >
                <option value="">—</option>
                {refs.secteurs.filter((s) => !fWilaya || String(s.wilayaCode) === fWilaya).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold uppercase opacity-60">{labels.tierOpt}</label>
            <select
              value={fTier}
              onChange={(e) => setFTier(e.target.value)}
              data-testid="edit-client-tier"
              className="h-11 w-full rounded-lg border border-(--border-default) bg-(--bg-surface) px-2 text-sm outline-none focus:border-(--brand-500)"
            >
              <option value="">—</option>
              {refs.tiers.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold uppercase opacity-60">GPS</label>
            <button
              type="button"
              onClick={captureGps}
              disabled={capturing}
              className="flex h-11 w-full items-center gap-2 rounded-lg border border-(--border-default) bg-(--bg-surface) px-3 text-sm font-bold outline-none focus:border-(--brand-500) disabled:opacity-60"
            >
              <MapPin size={15} className="shrink-0 text-(--brand-600)" />
              <span className="min-w-0 flex-1 truncate text-start font-mono text-xs tabular-nums" dir="ltr">
                {capturing ? "…" : fGps ? `${fGps.lat.toFixed(5)}, ${fGps.lng.toFixed(5)}` : (labels.useGps ?? "GPS")}
              </span>
              <Crosshair size={15} className={cn("shrink-0 opacity-60", capturing && "animate-spin")} />
            </button>
          </div>
          <LegacyClientQrField
            key={client.id}
            value={legacyQrEdit === undefined ? legacyQr : legacyQrEdit}
            changed={legacyQrEdit !== undefined}
            onChange={setLegacyQrEdit}
            disabled={editBusy}
          />
          {editErr && <p className="rounded-lg bg-red-500/10 p-2 text-xs font-bold text-red-500"><ErrText code={editErr} /></p>}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setEditOpen(false)} className="flex-1" disabled={editBusy}>{labels.cancel}</Button>
            <Button onClick={() => void doEdit()} disabled={editBusy} data-testid="save-client-edit" className="flex-[2]">
              {editBusy ? "…" : (labels.confirm ?? "OK")}
            </Button>
          </div>
        </fieldset>
      </Modal>
    </section>
  );
}
