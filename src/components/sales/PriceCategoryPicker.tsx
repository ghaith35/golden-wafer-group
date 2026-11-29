"use client";

import { cn } from "@/lib/utils";

export function PriceCategoryPicker({
  tiers, selection, onSelect, label, quantityLabel, retailLabel, inert = false,
}: {
  tiers: Array<{ id: string; name: string }>;
  selection: string | null | undefined;
  onSelect: (id: string | null | undefined) => void;
  label: string;
  quantityLabel: string;
  retailLabel: string;
  inert?: boolean;
}) {
  const options = [
    { id: undefined, name: quantityLabel },
    { id: null, name: retailLabel },
    ...[...tiers].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })),
  ];
  return (
    <div role="radiogroup" aria-label={label} className="no-scrollbar flex gap-1.5 overflow-x-auto" data-testid={inert ? undefined : "tier-buttons"}>
      {options.map(({ id, name }) => (
        <button
          key={id === undefined ? "auto" : id ?? "base"}
          type="button"
          role="radio"
          aria-checked={selection === id}
          data-testid={inert ? undefined : id === undefined ? "tier-auto" : id ? `tier-${id}` : "tier-base"}
          onClick={() => onSelect(id)}
          className={cn(
            "h-8 shrink-0 grow whitespace-nowrap rounded-lg border px-3 text-xs font-black shadow-sm transition-colors active:scale-[0.98]",
            selection === id
              ? "border-(--brand-500) bg-(--brand-500) text-(--brand-contrast)"
              : "border-(--border-default) bg-(--bg-overlay) hover:border-(--brand-500)"
          )}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
