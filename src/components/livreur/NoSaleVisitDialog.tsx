"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { MapPin } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { visitWithinRange } from "@/lib/livreur/visit-rules";
import { markNoSaleVisit } from "@/lib/livreur/visit-session";
import { getGpsFix, type GpsFix } from "@/lib/van-gps";
import { currentServerOrigin, getOutbox, newOperationId, offlineFetch, queueOp } from "@/lib/sync/client";

export function NoSaleVisitDialog({
  reasons, client, vanId, startedAt, onExit,
}: {
  reasons: string[];
  client: { id: string; gpsLat: number | null; gpsLng: number | null };
  vanId: string;
  startedAt: number;
  onExit: () => void;
}) {
  const t = useTranslations("noSaleVisit");
  const common = useTranslations("common");
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [fix, setFix] = useState<GpsFix | null>(null);
  const [checking, setChecking] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submitLock = useRef(false);
  const opId = useRef<string | null>(null);
  const point = client.gpsLat == null || client.gpsLng == null ? null : { lat: client.gpsLat, lng: client.gpsLng };
  const canSelect = !checking && visitWithinRange(fix, point);
  const needsLocation = !!point;
  const hasReason = reason !== null ? reasons.includes(reason) : !!note.trim();

  useEffect(() => {
    if (!needsLocation) return;
    let active = true;
    void getGpsFix(0).then((value) => {
      if (!active) return;
      setFix(value);
      setChecking(false);
    });
    return () => { active = false; };
  }, [needsLocation, refresh]);

  async function save() {
    if (submitLock.current || !hasReason || !canSelect) return;
    submitLock.current = true;
    setSaving(true);
    setError("");
    try {
      const current = await getGpsFix(0);
      setFix(current);
      if (!current || !visitWithinRange(current, point)) {
        setReason(null);
        return;
      }
      const now = Date.now();
      const origin = currentServerOrigin();
      const outbox = await getOutbox();
      if (outbox.some((row) =>
        !row.permanent && (!row.server || !origin || origin === row.server) &&
        (row.kind === "ticket" || row.kind === "order") && row.ts >= startedAt && row.payload.clientId === client.id
      )) {
        onExit();
        return;
      }
      const body = { clientId: client.id, startedAt, reason, note: note.trim(), lat: current.lat, lng: current.lng, locationId: vanId };
      opId.current ??= newOperationId();
      let response: Response | null = null;
      try {
        response = await offlineFetch("/api/visits/no-sale", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": opId.current },
          body: JSON.stringify(body),
        });
      } catch { /* queue below when the server cannot be reached */ }
      if (!response) {
        await queueOp("client-no-sale-visit", body, opId.current, now);
      } else if (!response.ok) {
        const result = await response.json().catch(() => null);
        if (result?.error === "visit_has_document") {
          onExit();
          return;
        }
        setError(t(result?.error === "visit_out_of_range" ? "tooFar" : result?.error === "bad_visit_reason" ? "reasonsChanged" : "saveFailed"));
        return;
      } else {
        markNoSaleVisit(vanId, client.id, new Date(now));
      }
      onExit();
    } catch {
      setError(t("saveFailed"));
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onExit} locked={saving} title={t("question")} icon={<MapPin size={18} />} footer={
      <div className="flex gap-2">
        <Button className="flex-1" variant="secondary" disabled={saving} onClick={onExit}>{common("cancel")}</Button>
        <Button className="flex-1" disabled={saving || !canSelect || !hasReason} onClick={() => void save()}>{t("ok")}</Button>
      </div>
    }>
      <div className="space-y-2">
        <p role="status" className="text-sm opacity-70">{!point ? t("noCustomerLocation") : checking ? t("checkingLocation") : !fix ? t("noLocation") : !canSelect ? t("tooFar") : t("selectReason")}</p>
        {!canSelect && point && !checking && (
          <Button variant="secondary" disabled={saving} onClick={() => { setChecking(true); setRefresh((value) => value + 1); }}>{t("retryLocation")}</Button>
        )}
        <div className="grid gap-2">
          {reasons.map((choice) => (
            <Button key={choice} variant={reason === choice ? "primary" : "secondary"} aria-pressed={reason === choice}
              disabled={!canSelect || saving} onClick={() => setReason(reason === choice ? null : choice)} className="h-auto min-h-11 whitespace-normal">
              {choice}
            </Button>
          ))}
        </div>
        <label className="block space-y-1 text-sm font-medium">
          <span>{t("reasonNote")}</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} disabled={!canSelect || saving}
            maxLength={500} rows={2} className="w-full rounded-lg border border-(--border-default) bg-(--bg-surface) p-2" />
        </label>
        {error && <p role="alert" className="text-sm font-bold text-red-600">{error}</p>}
      </div>
    </Modal>
  );
}
