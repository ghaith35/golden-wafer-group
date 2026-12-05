import { Check, Truck } from "lucide-react";
import { cn } from "@/lib/utils";

export function OrderVanButtons({ vans, selected, label, disabled, onSelect }: {
  vans: { id: string; name: string }[]; selected: string; label: string; disabled: boolean; onSelect: (id: string) => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {vans.map((van) => {
        const active = selected === van.id;
        return (
          <button type="button" key={van.id} aria-pressed={active} disabled={disabled} onClick={() => onSelect(van.id)}
            className={cn("flex min-h-14 min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-start text-xs font-black transition-colors disabled:opacity-60",
              active ? "border-(--brand-500) bg-(--gold-wash) text-(--gold-text) ring-1 ring-(--brand-500)" : "border-(--border-default) bg-(--bg-surface) hover:border-(--brand-500)")}>
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-(--brand-500)/15"><Truck size={15} aria-hidden="true" /></span>
            <bdi className="min-w-0 flex-1 wrap-anywhere">{van.name}</bdi>
            {active && <Check size={14} className="shrink-0" aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}
