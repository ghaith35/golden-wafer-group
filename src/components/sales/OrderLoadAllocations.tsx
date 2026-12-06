"use client";

import { useTranslations } from "next-intl";
import { ArrowDownToLine, Package, Truck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ErrText } from "@/components/ui/ErrText";
import { Input } from "@/components/ui/Input";
import { OrderCartonQuantity } from "@/components/sales/OrderCartonQuantity";
import type { OrderLoadRow } from "@/lib/sales/order-load";
import { cn } from "@/lib/utils";

const roundQty = (value: number) => Math.round(value * 1000) / 1000;

function maxFromVan(row: OrderLoadRow) {
  const available = Math.min(row.needed, row.free);
  if (row.packFactor == null) return available;
  return Math.max(0, roundQty(row.needed - Math.ceil((row.needed - available) / row.packFactor - 1e-9) * row.packFactor));
}

export function orderLoadAllocations(rows: OrderLoadRow[], choices: Record<string, string>, reactivate = false) {
  return rows.map((row) => {
    const factor = row.pack?.factor ?? 1;
    const choice = choices[row.productId] ?? String(reactivate ? maxFromVan(row) / factor : 0);
    const entered = Number(choice);
    const selected = row.pack ? roundQty(entered * factor) : entered;
    const remaining = roundQty(row.needed - selected);
    const invalid = !Number.isFinite(selected) || entered < 0 || roundQty(selected) !== selected || selected > Math.min(row.free, row.needed);
    const vanShort = row.vanStock + 1e-9 < row.held;
    const packShort = row.packFactor != null && remaining > 0 && Math.abs(remaining - Math.round(remaining / row.packFactor) * row.packFactor) > 1e-9;
    return { row, choice, selected, remaining, invalid, vanShort, packShort, depotShort: remaining > row.depotStock };
  });
}

export function OrderLoadAllocations({ allocations, busy, onChange }: {
  allocations: ReturnType<typeof orderLoadAllocations>;
  busy: boolean;
  onChange: (id: string, value: string) => void;
}) {
  const t = useTranslations("sales");
  return (
    <div className="space-y-3">
      {allocations.map(({ row, choice, selected, remaining, invalid, vanShort, packShort, depotShort }) => {
        const maximum = maxFromVan(row);
        const format = (value: number) => <OrderCartonQuantity quantity={value} unit={row.baseUnit} pack={row.pack} />;
        return (
          <section key={row.productId} className="space-y-3 rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-3 shadow-sm sm:p-4">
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
                  {t("loadReserveFromVan")} · <bdi>{row.pack?.name ?? row.baseUnit}</bdi>
                  <Input
                    type="number" min={0} max={Math.min(row.needed, row.free) / (row.pack?.factor ?? 1)} step={row.pack ? "any" : "0.001"} dir="ltr"
                    aria-label={`${t("loadReserveFromVan")} — ${row.name}`}
                    aria-invalid={invalid || vanShort}
                    disabled={busy || row.free <= 0}
                    value={choice}
                    onChange={(e) => onChange(row.productId, e.target.value)}
                    className="mt-1 text-center font-black tabular-nums"
                  />
                </label>
                {maximum > 0 && (
                  <Button type="button" variant="ghost" disabled={busy || selected === maximum} className="mt-1 w-full text-xs"
                    onClick={() => onChange(row.productId, String(maximum / (row.pack?.factor ?? 1)))}>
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
    </div>
  );
}
