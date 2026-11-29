"use client";

import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDownToLine, Package, Truck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ErrText } from "@/components/ui/ErrText";
import { Input } from "@/components/ui/Input";
import { dz } from "@/lib/format";
import type { OrderLoadRow } from "@/lib/sales/order-load";
import { cn } from "@/lib/utils";

const roundQty = (value: number) => Math.round(value * 1000) / 1000;

function maxFromVan(row: OrderLoadRow) {
  const available = Math.min(row.needed, row.free);
  if (row.packFactor == null) return available;
  return Math.max(0, roundQty(row.needed - Math.ceil((row.needed - available) / row.packFactor - 1e-9) * row.packFactor));
}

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
  const vanPickerId = useId();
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

  const allocations = (preview && "rows" in preview ? preview.rows : []).map((row) => {
    const choice = choices[row.productId] ?? String(reactivate ? maxFromVan(row) : 0);
    const selected = Number(choice);
    const remaining = roundQty(row.needed - selected);
    const invalid = !Number.isFinite(selected) || selected < 0 || roundQty(selected) !== selected || selected > Math.min(row.free, row.needed);
    const vanShort = row.vanStock + 1e-9 < row.held;
    const packShort = row.packFactor != null && remaining > 0 && Math.abs(remaining - Math.round(remaining / row.packFactor) * row.packFactor) > 1e-9;
    return { row, choice, selected, remaining, invalid, vanShort, packShort, depotShort: remaining > row.depotStock };
  });
  const blocked = allocations.some((x) => x.invalid || x.vanShort || x.packShort || x.depotShort);
  const fromDepot = allocations.some((x) => x.remaining > 0);

  return (
    <div className="space-y-3">
      <p className="text-sm text-(--text-secondary)">{t(reactivate ? "reactivateOrderM" : "confirmLoadM")}</p>
      <div className="space-y-1 text-sm font-bold">
        <label htmlFor={vanPickerId} className="block">{t("vanLabel")}</label>
        <select
          id={vanPickerId}
          value={vanId}
          disabled={busy}
          onChange={(e) => { clearError(); setPreview(null); setChoices({}); setVanId(e.target.value); }}
          className="h-11 w-full rounded-xl border border-(--border-default) bg-(--bg-surface) px-3 text-sm font-bold outline-none focus:border-(--brand-500)"
        >
          <option value="">{t("loadPickVan")}</option>
          {vans.map((van) => <option key={van.id} value={van.id}>{van.name}</option>)}
        </select>
      </div>
      {vanId && preview === null && <p role="status" className="rounded-xl bg-(--bg-sunken) p-3 text-sm">{tc("loading")}</p>}
      {allocations.map(({ row, choice, selected, remaining, invalid, vanShort, packShort, depotShort }) => {
        const maximum = maxFromVan(row);
        const format = (value: number) => <bdi>{dz(value, 3)} {row.baseUnit}</bdi>;
        return (
          <section key={row.productId} className="space-y-3 rounded-2xl border border-(--border-default) p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex min-w-0 items-center gap-2 text-sm font-black">
                <Package size={17} className="shrink-0 text-(--gold-text)" aria-hidden /> <bdi>{row.name}</bdi>
              </h3>
              <p className="rounded-full bg-(--bg-sunken) px-2.5 py-1 text-xs font-bold">
                {t("loadNeeded")} · {format(row.needed)}
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl bg-emerald-500/10 p-2.5">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-(--text-secondary)">
                  <Truck size={15} aria-hidden /> {t("loadVanFree")} · {format(row.free)}
                </p>
                {row.held > 0 && <p className="mt-1 text-xs text-(--text-secondary)">{t("loadVanHeld")} · {format(row.held)}</p>}
                <label className="mt-2 block text-xs font-bold">
                  {t("loadReserveFromVan")}
                  <Input
                    type="number" min={0} max={Math.min(row.needed, row.free)} step="0.001" dir="ltr"
                    aria-label={`${t("loadReserveFromVan")} — ${row.name}`}
                    aria-invalid={invalid || vanShort}
                    disabled={busy || row.free <= 0}
                    value={choice}
                    onChange={(e) => setChoices((previous) => ({ ...previous, [row.productId]: e.target.value }))}
                    className="mt-1 text-center font-black tabular-nums"
                  />
                </label>
                {maximum > 0 && (
                  <Button type="button" variant="ghost" disabled={busy || selected === maximum} className="mt-1 w-full text-xs"
                    onClick={() => setChoices((previous) => ({ ...previous, [row.productId]: String(maximum) }))}>
                    {t("loadUseVan")}
                  </Button>
                )}
              </div>
              <div className={cn("rounded-xl p-2.5", depotShort || packShort ? "bg-red-500/10" : "bg-(--bg-sunken)")}>
                <p className="flex items-center gap-1.5 text-xs font-semibold text-(--text-secondary)">
                  <ArrowDownToLine size={15} aria-hidden /> {t("loadDepotAvailable")} · {format(row.depotStock)}
                </p>
                <p className="mt-2 text-sm font-black">{t("loadFromDepot")} · {invalid ? "—" : format(remaining)}</p>
                {depotShort && <p className="mt-1 text-xs font-bold text-(--semantic-danger)">{t("loadDepotShort")} · {format(roundQty(remaining - row.depotStock))}</p>}
                {packShort && <p className="mt-1 text-xs font-bold text-(--semantic-danger)"><ErrText code="pack_only_qty" /></p>}
              </div>
            </div>
            {invalid && <p className="text-xs font-bold text-(--semantic-danger)">{t("loadInvalidVanQty")}</p>}
            {vanShort && <p className="text-xs font-bold text-(--semantic-danger)">{t("loadVanDeficit")}</p>}
          </section>
        );
      })}
      {(error || (preview && "error" in preview)) && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-500/10 p-2.5 text-sm font-bold text-(--semantic-danger)">
          <span><ErrText code={error ?? (preview && "error" in preview ? preview.error : "failed")} /></span>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => { clearError(); setPreview(null); setAttempt((n) => n + 1); }}>
            {t("loadRefresh")}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2 border-t border-(--border-default) pt-3">
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel} className="flex-1">{t("cancel")}</Button>
        <Button
          type="button"
          disabled={busy || allocations.length === 0 || blocked}
          onClick={() => {
            if (preview && "rows" in preview) {
              onConfirm(vanId, Object.fromEntries(allocations.map(({ row, selected }) => [row.productId, selected])), preview.orderVersion);
            }
          }}
          className="flex-[2]"
        >
          {busy ? "…" : reactivate ? t("reactivateOrder") : fromDepot ? t("confirmLoad") : t("loadConfirmReserve")}
        </Button>
      </div>
    </div>
  );
}
