"use client";

import { useState, type ReactNode } from "react";
import { Camera, Lock, Plus, UserRound, X } from "lucide-react";
import { queueOp, syncNow } from "@/lib/sync/client";
import { compressToJpegDataUrl } from "@/lib/photo";
import { CameraCapture } from "@/components/camera/CameraCapture";
import { cn } from "@/lib/utils";

const MAX_PHOTOS = 6;

/// Bottom sheet for one client: "the shop is closed" → camera pops up → one or
/// several photos → saved on the phone (works offline) and sent to the admin at
/// the next sync. Nothing is sent until the driver taps the closed button.
export function ClosedShopSheet({
  client,
  pos,
  alreadyClosed,
  labels,
  onView,
  actions,
  onClose,
  onSaved,
}: {
  client: { id: string; name: string; code: string };
  pos: { lat: number; lng: number } | null;
  alreadyClosed: boolean;
  labels: Record<string, string>;
  /// Opens the client's page (the same one reached from the clients list).
  onView?: () => void;
  actions?: ReactNode;
  onClose: () => void;
  onSaved: (clientId: string, queuedOffline: boolean) => void;
}) {
  const [photos, setPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  /// Live in-app camera (opens straight on the back camera). If the phone
  /// refuses it, we fall back to the system picker below.
  const [camOpen, setCamOpen] = useState(false);
  const openCamera = () => {
    setErr(null);
    setCamOpen(true);
  };

  async function addPhoto(blob: Blob) {
    setBusy(true);
    try {
      const url = await compressToJpegDataUrl(blob);
      setPhotos((p) => [...p, url].slice(0, MAX_PHOTOS));
    } catch {
      setErr(labels.closedErr);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!photos.length || saving) return;
    setSaving(true);
    setErr(null);
    try {
      // Persisted in the phone's outbox first — a sync failure can never lose it.
      await queueOp("client-closed", { clientId: client.id, photos, lat: pos?.lat ?? null, lng: pos?.lng ?? null });
      const online = typeof navigator === "undefined" || navigator.onLine !== false;
      let sent = false;
      if (online) {
        try {
          await syncNow();
          sent = true;
        } catch {
          sent = false; // stays queued; next sync sends it
        }
      }
      onSaved(client.id, !sent);
      onClose();
    } catch {
      setErr(labels.closedErr);
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 sm:items-center" role="dialog" aria-label={client.name}>
      <div className="max-h-[92vh] w-full max-w-md space-y-3 overflow-y-auto rounded-t-3xl bg-(--bg-surface) p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-3xl">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-black">{client.name}</h2>
            <p className="truncate font-mono text-xs opacity-60" dir="ltr">{client.code}</p>
          </div>
          <button type="button" aria-label="close" onClick={onClose} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-(--border-default)">
            <X size={18} />
          </button>
        </div>

        {alreadyClosed && (
          <p className="rounded-xl bg-amber-500/15 p-2.5 text-xs font-black text-amber-600">🔒 {labels.closedBadge}</p>
        )}

        {camOpen && (
          <CameraCapture
            labels={{ shoot: labels.closedShoot ?? "", cancel: labels.closedCancel ?? "" }}
            onClose={() => setCamOpen(false)}
            onCapture={(b) => {
              setCamOpen(false);
              void addPhoto(b);
            }}
            onFail={() => {
              // Camera only — never the gallery/file picker. Tell the driver why
              // and let him retry with the button.
              setCamOpen(false);
              setErr(labels.closedCamFail ?? labels.closedErr);
            }}
          />
        )}

        {photos.length === 0 && !camOpen && actions}

        {photos.length === 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {onView && (
              <button
                type="button"
                onClick={onView}
                className="gw-rise flex h-20 w-full flex-col items-center justify-center gap-1.5 rounded-2xl bg-gradient-brand text-base font-black text-(--brand-contrast) shadow-lg transition-transform active:scale-[0.97]"
              >
                <UserRound size={22} />
                {labels.viewClient}
              </button>
            )}
            <button
              type="button"
              onClick={openCamera}
              disabled={busy}
              style={onView ? { animationDelay: "70ms" } : undefined}
              className={cn(
                "gw-rise flex h-20 w-full flex-col items-center justify-center gap-1.5 rounded-2xl bg-red-600 text-base font-black text-white shadow-lg transition-transform active:scale-[0.97] disabled:opacity-60",
                !onView && "col-span-2 flex-row gap-3 text-lg"
              )}
            >
              <Lock size={22} />
              {busy ? "…" : labels.closedShop}
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              {photos.map((src, i) => (
                <div key={i} className="relative aspect-square overflow-hidden rounded-xl border border-(--border-default)">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={src} alt="" className="h-full w-full object-cover" />
                  <button
                    type="button"
                    aria-label="remove"
                    onClick={() => setPhotos((p) => p.filter((_, j) => j !== i))}
                    className="absolute end-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              {photos.length < MAX_PHOTOS && (
                <button
                  type="button"
                  onClick={openCamera}
                  disabled={busy}
                  className="flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-(--border-default) text-xs font-black disabled:opacity-60"
                >
                  {busy ? "…" : <><Plus size={20} /><Camera size={16} className="opacity-60" />{labels.closedAddPhoto}</>}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || busy}
              className={cn("flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-brand text-base font-black text-(--brand-contrast) shadow active:scale-[0.98]", (saving || busy) && "opacity-60")}
            >
              {saving ? "…" : `${labels.closedSave} (${photos.length})`}
            </button>
          </>
        )}
        <p className="text-center text-[11px] font-bold opacity-60">{labels.closedHint}</p>
        {err && <p className="rounded-xl bg-red-500/10 p-2.5 text-xs font-bold text-red-500">{err}</p>}
      </div>
    </div>
  );
}
