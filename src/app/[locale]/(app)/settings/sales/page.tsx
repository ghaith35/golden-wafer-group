"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { TICKET_LOGOS, ticketLogoAsset } from "@/lib/brand/ticket-logos";
import { TICKET_HERO } from "@/lib/brand/ticketHero";
import { Switch } from "@/components/ui/Toggle";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SettingsPanel, SettingsCard, SettingRow, useSectionText } from "@/components/settings/SettingsPanel";
import { api, type Settings } from "@/components/settings/api";

const HINTS: Record<string, string> = {
  creditSalesEnabled: "creditHint",
  debtTrackingEnabled: "debtHint",
  transferConfirmRequired: "transferConfirmHint",
  gpsEnabled: "gpsHint",
  supplierFilterEnabled: "supplierFilterHint",
  threePackEnabled: "threePackHint",
} as const;

/// Company settings that administrators can manage from the Sales section.
const BOOL_TOGGLES = [
  "creditSalesEnabled",
  "debtTrackingEnabled",
  "transferConfirmRequired",
  "gpsEnabled",
  "supplierFilterEnabled",
  "threePackEnabled",
] as const;

export default function SalesSettingsPage() {
  const t = useTranslations("settings");
  const tc = useTranslations("common");
  const { title, description } = useSectionText("sales", "salesDesc");
  const [settings, setSettings] = useState<Settings | null>(null);

  const [savingLogo, setSavingLogo] = useState(false);
  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    api("/api/settings").then(setSettings).catch(console.error);
  }, []);

  async function patch(patch: Record<string, unknown>) {
    setSettings(await api("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }));
  }

  async function chooseLogo(ticketLogo: (typeof TICKET_LOGOS)[number]) {
    setSavingLogo(true);
    setLogoError(false);
    try {
      const updated = await api("/api/settings", { method: "PATCH", body: JSON.stringify({ ticketLogo }) });
      setSettings((current) => current ? { ...current, ticketLogo: updated.ticketLogo } : current);
    } catch {
      setLogoError(true);
    } finally {
      setSavingLogo(false);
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
      <SettingsCard title={t("ticketLogoTitle")} description={t("ticketLogoHint")}>
        <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 sm:p-4" aria-busy={savingLogo}>
          {TICKET_LOGOS.map((logo) => {
            const selected = (settings.ticketLogo ?? "default") === logo;
            return (
              <button
                key={logo}
                type="button"
                aria-pressed={selected}
                disabled={savingLogo || selected}
                onClick={() => void chooseLogo(logo)}
                className={`relative min-w-0 overflow-hidden rounded-2xl border bg-(--bg-surface) text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--brand-500) ${selected ? "border-(--brand-500) ring-1 ring-(--brand-500)" : "border-(--border-default) enabled:hover:border-(--brand-500)"}`}
              >
                {selected && <span aria-hidden="true" className="absolute end-2 top-2 grid size-7 place-items-center rounded-full bg-amber-400 text-base text-black">✓</span>}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ticketLogoAsset(logo) ?? TICKET_HERO} alt="" className="aspect-[4/3] w-full bg-white object-contain p-2" />
                <span className="block px-2 py-2.5">{t(`ticketLogos.${logo}`)}</span>
              </button>
            );
          })}
        </div>
        {logoError && <p role="alert" className="px-4 pb-3 text-sm text-red-700">{t("ticketLogoError")}</p>}
      </SettingsCard>
    </SettingsPanel>
  );
}
