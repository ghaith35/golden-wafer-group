"use client";

import { useTranslations } from "next-intl";
import { Modal } from "@/components/ui/Modal";

export function VanPickerDialog({ vans, draft, onChange, onApply, onClose }: {
  vans: Array<{ id: string; name: string }>;
  draft: string[] | null;
  onChange: (ids: string[]) => void;
  onApply: (ids: string[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations("dashboard");
  const ids = draft ?? [];
  return (
    <Modal open={draft !== null} onClose={onClose} title={t("filterVans")} width="sm">
      <div className="max-h-[50vh] space-y-1 overflow-y-auto">
        {vans.map((van) => (
          <label key={van.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-(--bg-sunken)">
            <input type="checkbox" checked={ids.includes(van.id)}
              onChange={(event) => onChange(event.target.checked ? [...ids, van.id] : ids.filter((id) => id !== van.id))} />
            <span dir="auto">{van.name}</span>
          </label>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className="min-h-11 rounded-lg border border-(--border-default) px-3 py-2 text-sm font-bold" onClick={() => onApply([])}>{t("companyOverview")}</button>
        <button type="button" className="min-h-11 rounded-lg bg-(--brand-500) px-3 py-2 text-sm font-bold text-(--brand-contrast) disabled:opacity-50" disabled={!ids.length} onClick={() => onApply(ids)}>{t("rangeApply")}</button>
      </div>
    </Modal>
  );
}
