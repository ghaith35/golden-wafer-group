"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft, ChevronRight, Search, Wallet } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { clientSearchMatcher } from "@/lib/clients/display";
import { dzMoney } from "@/lib/format";
import { goPage } from "@/lib/sync/client";

type Debtor = { id: string; name: string; code: string; phone: string | null; sector: string | null; balance: number };

export function ClientDebts({ locale, day, vanName, clients }: { locale: string; day: string; vanName: string; clients: Debtor[] }) {
  const t = useTranslations("driverDebts");
  const ts = useTranslations("vanStatistics");
  const router = useRouter();
  const [query, setQuery] = useState("");
  const base = `/${locale}/livreur/${day}`;
  const matches = clients.filter(clientSearchMatcher(query));
  const total = clients.reduce((sum, client) => sum + client.balance, 0);
  return (
    <div className="mx-auto max-w-3xl space-y-3 p-3 sm:p-5">
      <header className="flex items-center gap-3">
        <button type="button" aria-label={ts("back")} onClick={() => goPage(router, `${base}/dashboard`)}
          className="grid size-11 shrink-0 place-items-center rounded-xl border border-(--border-default) bg-(--bg-overlay)">
          <ArrowLeft size={18} aria-hidden="true" className="rtl:rotate-180" />
        </button>
        <div className="min-w-0">
          <h1 className="text-xl font-black">{t("title")}</h1>
          <bdi className="text-xs text-(--text-secondary)">{vanName}</bdi>
        </div>
      </header>
      <section className="rounded-[1.4rem] border border-amber-700/30 bg-linear-to-br from-[#201a11] to-[#493514] p-4 text-[#fff9eb]">
        <h2 className="flex items-center gap-2 text-sm font-bold text-[#f1d286]"><Wallet size={17} aria-hidden="true" />{t("total")}</h2>
        <bdi className="mt-2 block wrap-anywhere text-2xl font-black tabular-nums">{dzMoney(total, 2)}</bdi>
        <p className="mt-1 text-xs font-semibold text-[#e9dcc1]">{t("count", { count: clients.length })}</p>
      </section>
      {clients.length > 0 && (
        <div className="relative">
          <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-(--text-secondary)" />
          <Input type="search" aria-label={t("search")} placeholder={t("search")} value={query}
            onChange={(event) => setQuery(event.target.value)} className="ps-9" />
        </div>
      )}
      {matches.length ? (
        <ul className="divide-y divide-(--border-subtle) rounded-2xl border border-(--border-default) bg-(--bg-overlay) px-3">
          {matches.map((client) => (
            <li key={client.id}>
              <button type="button" onClick={() => goPage(router, `${base}/client/${encodeURIComponent(client.id)}`)}
                className="flex min-h-14 w-full items-center gap-2 py-2.5 text-start">
                <span className="min-w-0 flex-1">
                  <bdi className="block wrap-anywhere text-sm font-bold">{client.name}</bdi>
                  <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-(--text-secondary)">
                    <bdi>{client.code}</bdi>{client.sector && <bdi>{client.sector}</bdi>}
                  </span>
                </span>
                <bdi className="max-w-[42%] wrap-anywhere text-end text-sm font-black tabular-nums">{dzMoney(client.balance, 2)}</bdi>
                <ChevronRight size={15} aria-hidden="true" className="shrink-0 text-(--brand-600) rtl:rotate-180" />
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="rounded-2xl border border-dashed border-(--border-default) p-5 text-center text-sm text-(--text-secondary)">{t(clients.length ? "noMatches" : "empty")}</p>}
    </div>
  );
}
