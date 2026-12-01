"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { RefList, type RefRow } from "@/components/settings/RefList";
import { SettingsPanel, useSectionText } from "@/components/settings/SettingsPanel";
import { visitReasons } from "@/lib/livreur/visit-rules";
import { api, crud, type Settings } from "@/components/settings/api";

export default function CatalogSettingsPage() {
  const t = useTranslations("settings");
  const tv = useTranslations("noSaleVisit");
  const tc = useTranslations("common");
  const { title, description } = useSectionText("catalog", "catalogDesc");
  const [units, setUnits] = useState<RefRow[]>([]);
  const [tiers, setTiers] = useState<RefRow[]>([]);
  const [expenseTypes, setExpenseTypes] = useState<RefRow[]>([]);
  const [reasons, setReasons] = useState<string[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    Promise.all([api("/api/settings/units"), api("/api/settings/price-tiers"), api("/api/settings/expense-types"), api("/api/settings")])
      .then(([u, pt, et, settings]: [RefRow[], RefRow[], RefRow[], Settings]) => {
        setUnits(u);
        setTiers(pt);
        setExpenseTypes(et);
        setReasons(visitReasons(String(settings.noSaleVisitReasons ?? "")));
        setReady(true);
      })
      .catch(console.error);
  }, []);

  async function saveReasons(next: string[]) {
    if (next.length > 30 || next.some((reason) => !reason || reason.length > 100 || /[\r\n]/.test(reason))) {
      throw new Error(tv("settingsError"));
    }
    const updated: Settings = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ noSaleVisitReasons: next.join("\n") }),
    });
    setReasons(visitReasons(String(updated.noSaleVisitReasons ?? "")));
  }

  if (!ready) return <p className="py-6 text-sm opacity-60">{tc("loading")}</p>;

  return (
    <SettingsPanel title={title} description={description}>
      <RefList title={t("units")} rows={units} addLabel={tc("add")} nameLabel={tc("name")} {...crud("/api/settings/units", setUnits)} />
      <RefList title={t("priceTiers")} rows={tiers} addLabel={tc("add")} nameLabel={tc("name")} {...crud("/api/settings/price-tiers", setTiers)} />
      <RefList title={t("expenseTypes")} rows={expenseTypes} addLabel={tc("add")} nameLabel={tc("name")} {...crud("/api/settings/expense-types", setExpenseTypes)} />
      <RefList
        title={tv("settingsTitle")}
        rows={reasons.map((name) => ({ id: name, name, isActive: true }))}
        addLabel={tc("add")}
        nameLabel={tc("name")}
        onAdd={async (name) => {
          if (!reasons.includes(name)) await saveReasons([...reasons, name]);
        }}
        onRename={async (row, name) => {
          const replacement = name.trim();
          if (replacement !== row.name && !reasons.includes(replacement)) {
            await saveReasons(reasons.map((reason) => reason === row.name ? replacement : reason));
          }
        }}
        onDelete={async (row) => {
          if (confirm(`${row.name} ?`)) await saveReasons(reasons.filter((reason) => reason !== row.name));
        }}
      />
    </SettingsPanel>
  );
}
