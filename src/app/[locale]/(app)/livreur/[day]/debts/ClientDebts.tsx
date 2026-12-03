"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft, ChevronDown, HandCoins, ReceiptText, Search, Wallet } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { clientSearchMatcher, normSearch } from "@/lib/clients/display";
import { notifyDataChanged } from "@/lib/data-sync";
import type { clientDebtDocuments } from "@/lib/debts/client-documents";
import { dzMoney, fmtDT } from "@/lib/format";
import { goPage, newOperationId } from "@/lib/sync/client";

type Debtor = { id: string; name: string; code: string; phone: string | null; sector: string | null; balance: number };
type Ledger = { balance: number; documents: Awaited<ReturnType<typeof clientDebtDocuments>> };

function DebtLedger({ client, day, locale, onBalance, operations }: {
  client: Debtor; day: string; locale: string; onBalance: (balance: number) => void;
  operations: React.RefObject<Map<string, { amount: number; id: string }>>;
}) {
  const t = useTranslations("driverDebts");
  const td = useTranslations("debts");
  const ts = useTranslations("vanStatistics.debt");
  const [ledger, setLedger] = useState<Ledger>();
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [paying, setPaying] = useState(false);
  const [amountText, setAmountText] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const sending = useRef(false);
  const url = `/api/livreur/debts?${new URLSearchParams({ clientId: client.id, day })}`;

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("ledger");
        setLedger(await response.json() as Ledger);
      })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [url, reload]);

  async function collect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ledger || sending.current) return;
    const normalized = normSearch(amountText).replace(/[,٫]/g, ".");
    const amount = /^\d+(\.\d{1,2})?$/.test(normalized) ? Number(normalized) : 0;
    if (!amount || !Number.isFinite(amount)) { setFeedback(t("badAmount")); return; }
    const pending = operations.current.get(client.id);
    if (amount > ledger.balance && pending?.amount !== amount) { setFeedback(td("overpayment")); return; }
    const opId = pending?.amount === amount ? pending.id : newOperationId();
    operations.current.set(client.id, { amount, id: opId });
    sending.current = true;
    setBusy(true);
    setFeedback("");
    try {
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, opId }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        setFeedback(data?.error === "overpayment" ? td("overpayment") : data?.error === "no_balance" ? td("noBalance") : t("paymentError"));
        return;
      }
      const updated = await response.json() as Ledger;
      setLedger(updated);
      setPaying(false);
      setSaved(true);
      operations.current.delete(client.id);
      onBalance(updated.balance);
      notifyDataChanged();
    } catch {
      setFeedback(t("paymentError"));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (!ledger) return <div className="border-t border-(--border-subtle) py-3 text-sm text-(--text-secondary)" role="status">
    {loadError ? <>{t("loadError")} <Button variant="ghost" onClick={() => { setLoadError(false); setReload((value) => value + 1); }}>{t("retry")}</Button></> : t("loading")}
  </div>;

  return (
    <div className="space-y-3 border-t border-(--border-subtle) py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-black"><ReceiptText size={16} aria-hidden="true" />{t("invoices")}</h2>
        {ledger.balance > 0 && !paying && (
          <Button type="button" onClick={() => { setAmountText(String(ledger.balance)); setSaved(false); setPaying(true); }}>
            <HandCoins size={16} className="me-1.5" aria-hidden="true" />{td("pay")}
          </Button>
        )}
      </div>
      {saved && <p role="status" className="text-sm font-semibold text-(--semantic-success)">{t("saved")}</p>}
      {paying && (
        <form onSubmit={collect} className="space-y-2 rounded-xl bg-(--bg-sunken) p-3">
          <label className="block text-xs font-bold">{td("amount")}
            <Input value={amountText} onChange={(event) => setAmountText(event.target.value)} inputMode="decimal" dir="ltr" disabled={busy} className="mt-1" />
          </label>
          {feedback && <p role="alert" className="text-sm text-(--semantic-danger)">{feedback}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setFeedback(""); setPaying(false); }}>{td("cancel")}</Button>
            <Button type="submit" disabled={busy}>{busy ? t("loading") : td("save")}</Button>
          </div>
        </form>
      )}
      {ledger.documents.length ? (
        <div>
          <p className="mb-2 text-xs text-(--text-secondary)">{td("appliedTo")}</p>
          <ul className="divide-y divide-(--border-subtle) rounded-xl border border-(--border-default) px-2.5">
            {ledger.documents.map((document) => (
              <li key={document.id} className="py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-1 text-xs">
                  <span className="font-bold">{ts(document.kind === "INVOICE" ? "invoice" : document.kind === "DELIVERY" ? "delivery" : "ticket")} <bdi>{document.number}</bdi></span>
                  <bdi className="text-(--text-secondary)">{fmtDT(document.date, locale)}</bdi>
                </div>
                <dl className="mt-1.5 grid grid-cols-3 gap-1 text-[11px]">
                  {([["total", document.total], ["paid", document.paid], ["balance", document.due]] as const).map(([key, value]) => (
                    <div key={key} className="min-w-0">
                      <dt className="text-(--text-secondary)">{td(key)}</dt>
                      <dd className="wrap-anywhere font-black"><bdi>{dzMoney(value, 2)}</bdi></dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </div>
      ) : <p className="text-xs text-(--text-secondary)">{ledger.balance ? t("noInvoices") : td("settled")}</p>}
    </div>
  );
}

export function ClientDebts({ locale, day, vanName, clients }: { locale: string; day: string; vanName: string; clients: Debtor[] }) {
  const t = useTranslations("driverDebts");
  const ts = useTranslations("vanStatistics");
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Debtor | null>(null);
  const [updatedBalances, setUpdatedBalances] = useState<Record<string, number>>({});
  const operations = useRef(new Map<string, { amount: number; id: string }>());
  const base = `/${locale}/livreur/${day}`;
  const selectedMissing = selected && !clients.some((client) => client.id === selected.id);
  const visibleClients = selectedMissing ? [...clients, selected] : clients;
  const rows = visibleClients.map((client) => ({ ...client, balance: updatedBalances[client.id] ?? client.balance }));
  const active = rows.filter((client) => client.balance > 0);
  const matches = rows.filter((client) => client.balance > 0 || client.id === selected?.id).filter(clientSearchMatcher(query));
  const total = active.reduce((sum, client) => sum + client.balance, 0);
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
        <p className="mt-1 text-xs font-semibold text-[#e9dcc1]">{t("count", { count: active.length })}</p>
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
              <button type="button" aria-expanded={selected?.id === client.id} onClick={() => setSelected(selected?.id === client.id ? null : client)}
                className="flex min-h-14 w-full items-center gap-2 py-2.5 text-start">
                <span className="min-w-0 flex-1">
                  <bdi className="block wrap-anywhere text-sm font-bold">{client.name}</bdi>
                  <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-(--text-secondary)">
                    <bdi>{client.code}</bdi>{client.sector && <bdi>{client.sector}</bdi>}
                  </span>
                </span>
                <bdi className="max-w-[42%] wrap-anywhere text-end text-sm font-black tabular-nums">{dzMoney(client.balance, 2)}</bdi>
                <ChevronDown size={15} aria-hidden="true" className={`shrink-0 text-(--brand-600) ${selected?.id === client.id ? "rotate-180" : ""}`} />
              </button>
              {selected?.id === client.id && <DebtLedger client={client} day={day} locale={locale} operations={operations}
                onBalance={(balance) => setUpdatedBalances((current) => ({ ...current, [client.id]: balance }))} />}
            </li>
          ))}
        </ul>
      ) : <p className="rounded-2xl border border-dashed border-(--border-default) p-5 text-center text-sm text-(--text-secondary)">{t(active.length ? "noMatches" : "empty")}</p>}
    </div>
  );
}
