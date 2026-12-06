"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { ErrText } from "@/components/ui/ErrText";
import { OrderLoadAllocations, orderLoadAllocations } from "@/components/sales/OrderLoadAllocations";
import { OrderVanButtons } from "@/components/sales/OrderVanButtons";
import type { OrderLoadRow } from "@/lib/sales/order-load";

export function OrderLoadPicker({
  orderId, initialVan, vans, reactivate, busy, error, clearError, onCancel, onConfirm,
}: {
  orderId: string;
  initialVan: string | null;
  vans: { id: string; name: string }[];
  reactivate: boolean;
  busy: boolean;
  error: string | null;
  clearError: () => void;
  onCancel: () => void;
  onConfirm: (vanId: string, fromVan: Record<string, number>, orderVersion: string) => void;
}) {
  const t = useTranslations("sales");
  const tc = useTranslations("common");
  const [vanId, setVanId] = useState(vans.some((van) => van.id === initialVan) ? initialVan ?? "" : "");
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<{ rows: OrderLoadRow[]; orderVersion: string } | { error: string } | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!vanId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ loadFor: vanId });
    if (reactivate) params.set("reactivate", "1");
    fetch(`/api/sales/${encodeURIComponent(orderId)}?${params}`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      const data = await response.json();
      if (controller.signal.aborted) return;
      setPreview(response.ok && Array.isArray(data?.rows) && typeof data.orderVersion === "string"
        ? { rows: data.rows, orderVersion: data.orderVersion }
        : { error: data?.error ?? "failed" });
    }).catch(() => {
      if (!controller.signal.aborted) setPreview({ error: "failed" });
    });
    return () => controller.abort();
  }, [vanId, orderId, reactivate, attempt]);

  const allocations = orderLoadAllocations(preview && "rows" in preview ? preview.rows : [], choices, reactivate);
  const blocked = allocations.some((x) => x.invalid || x.vanShort || x.packShort || x.depotShort);
  const fromDepot = allocations.some((x) => x.remaining > 0);

  return (
    <div className="space-y-3">
      <div className="space-y-3 rounded-2xl border border-(--brand-500)/30 bg-linear-to-br from-(--gold-wash) to-(--bg-overlay) p-3 sm:p-4">
        <p className="text-sm leading-relaxed text-(--text-secondary)">{t(reactivate ? "reactivateOrderM" : "confirmLoadM")}</p>
        <h3 className="text-sm font-black">{t("loadPickVan")}</h3>
        <OrderVanButtons vans={vans} selected={vanId} label={t("vanLabel")} disabled={busy}
          onSelect={(id) => { if (id !== vanId) { clearError(); setPreview(null); setChoices({}); setVanId(id); } }} />
      </div>
      {vanId && preview === null && <p role="status" className="rounded-xl bg-(--bg-sunken) p-3 text-sm">{tc("loading")}</p>}
      <OrderLoadAllocations allocations={allocations} busy={busy}
        onChange={(id, value) => setChoices((previous) => ({ ...previous, [id]: value }))} />
      {(error || (preview && "error" in preview)) && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-500/10 p-2.5 text-sm font-bold text-(--semantic-danger)">
          <span><ErrText code={error ?? (preview && "error" in preview ? preview.error : "failed")} /></span>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => { clearError(); setPreview(null); setAttempt((n) => n + 1); }}>
            {t("loadRefresh")}
          </Button>
        </div>
      )}
      <div className="sticky bottom-0 z-10 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2 border-t border-(--border-default) bg-(--bg-overlay) py-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel} className="flex-1">{t("cancel")}</Button>
        <Button
          type="button"
          disabled={busy || allocations.length === 0 || blocked}
          onClick={() => {
            if (preview && "rows" in preview) {
              onConfirm(vanId, Object.fromEntries(allocations.map(({ row, selected }) => [row.productId, selected])), preview.orderVersion);
            }
          }}
          className="min-h-11 whitespace-normal"
        >
          {busy ? "…" : reactivate ? t("reactivateOrder") : fromDepot ? t("confirmLoad") : t("loadConfirmReserve")}
        </Button>
      </div>
    </div>
  );
}
