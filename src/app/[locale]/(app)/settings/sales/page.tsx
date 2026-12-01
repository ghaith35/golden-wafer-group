"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { visitReasons } from "@/lib/livreur/visit-rules";
import { Switch } from "@/components/ui/Toggle";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SettingsPanel, SettingsCard, SettingRow, useSectionText } from "@/components/settings/SettingsPanel";
import { api, type Settings } from "@/components/settings/api";

const HINTS: Record<string, string> = {
  debtTrackingEnabled: "debtHint",
  transferConfirmRequired: "transferConfirmHint",
  gpsEnabled: "gpsHint",
  supplierFilterEnabled: "supplierFilterHint",
  threePackEnabled: "threePackHint",
} as const;

/// Client-visible toggles only. The business-model toggles (expiry, credit
/// sales, remise, deposits, multi-depot, facture pro, POS, oversell, piece
/// sales) plus costing/van-binding are VENDOR-controlled (hidden UI + API).
const BOOL_TOGGLES = [
  "debtTrackingEnabled",
  "transferConfirmRequired",
  "gpsEnabled",
  "supplierFilterEnabled",
  "threePackEnabled",
] as const;

export default function SalesSettingsPage() {
  const t = useTranslations("settings");
  const tv = useTranslations("noSaleVisit");
  const tc = useTranslations("common");
  const { title, description } = useSectionText("sales", "salesDesc");
  const [settings, setSettings] = useState<Settings | null>(null);

  const [reasonsText, setReasonsText] = useState("");
  const [reasonsSaving, setReasonsSaving] = useState(false);
  const [reasonsMessage, setReasonsMessage] = useState<"saved" | "invalid" | "failed" | null>(null);

  useEffect(() => {
    api("/api/settings").then((value: Settings) => {
      setSettings(value);
      setReasonsText(String(value.noSaleVisitReasons ?? ""));
    }).catch(console.error);
  }, []);

  async function patch(patch: Record<string, unknown>) {
    setSettings(await api("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }));
  }

  async function saveReasons(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setReasonsMessage(null);
    const reasons = visitReasons(reasonsText);
    if (reasons.length > 30 || reasons.some((reason) => reason.length > 100)) {
      setReasonsMessage("invalid");
      return;
    }
    setReasonsSaving(true);
    try {
      const normalized = reasons.join("\n");
      await patch({ noSaleVisitReasons: normalized });
      setReasonsText(normalized);
      setReasonsMessage("saved");
    } catch {
      setReasonsMessage("failed");
    } finally {
      setReasonsSaving(false);
    }
  }

  if (!settings) return <p className="py-6 text-sm opacity-60">{tc("loading")}</p>;

  return (
    <SettingsPanel title={title} description={description}>
      <SettingsCard title={t("sales")} description={description}>
        {BOOL_TOGGLES.map((key) => (
          <SettingRow key={key} label={t(key)} description={t(HINTS[key])}>
            <div className="flex sm:justify-end">
              <Switch checked={Boolean(settings[key])} onChange={(v) => patch({ [key]: v })} label={t(key)} />
            </div>
          </SettingRow>
        ))}
        {/* Max journée length (overtime flags on presence) */}
        <SettingRow label={t("maxDayHours")} description={t("maxDayHoursHint")}>
          <input
            type="number" min={1} max={24} step={0.5}
            value={String(settings.maxDayHours ?? "")}
            onChange={(e) => patch({ maxDayHours: e.target.value === "" ? null : Number(e.target.value) })}
            dir="ltr"
            className="h-11 w-full rounded-[11px] border border-(--border-default) bg-(--bg-surface) px-3 text-sm font-semibold tabular-nums outline-none focus:border-(--brand-500)"
          />
        </SettingRow>
        {/* Thermal ticket language (Arabic RTL / French LTR) */}
        <SettingRow label={t("ticketLang")} description={t("ticketLangHint")}>
          <SegmentedControl
            value={String(settings.ticketLang ?? "fr") as "ar" | "fr"}
            onChange={(l) => patch({ ticketLang: l })}
            ariaLabel={t("ticketLang")}
            options={[{ value: "ar", label: "عربي" }, { value: "fr", label: "Français" }]}
          />
        </SettingRow>
      </SettingsCard>
      <SettingsCard title={tv("settingsTitle")} description={tv("settingsHint")}>
        <form className="space-y-3 p-4" onSubmit={saveReasons}>
          <textarea
            aria-label={tv("settingsTitle")} rows={5} maxLength={4000} value={reasonsText} disabled={reasonsSaving}
            onChange={(event) => { setReasonsText(event.target.value); setReasonsMessage(null); }}
            className="w-full rounded-xl border border-(--border-default) bg-(--bg-surface) p-3 text-sm"
          />
          {reasonsMessage && (
            <p role={reasonsMessage === "saved" ? "status" : "alert"} className="text-sm">
              {tv(reasonsMessage === "saved" ? "settingsSaved" : reasonsMessage === "invalid" ? "settingsError" : "saveFailed")}
            </p>
          )}
          <Button type="submit" disabled={reasonsSaving || reasonsText === (settings.noSaleVisitReasons ?? "")}>{tc("save")}</Button>
        </form>
      </SettingsCard>
    </SettingsPanel>
  );
}
