"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  BarChart3, ChevronLeft, ChevronRight, Clock, Inbox, Package, Receipt, Route,
  ShoppingCart, Truck, Trophy, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { RangePicker } from "@/components/dashboard/RangePicker";
import { TrendChart } from "@/components/dashboard/charts";
import { EmptyState } from "@/components/motion/EmptyState";
import { KpiCard } from "@/components/ui/Card";
import { cn } from "@/lib/utils";
import { useDataVersion } from "@/lib/data-sync";
import { BUSINESS_TZ, dz, dzMoney } from "@/lib/format";
import { reportDay, type FleetVan, type VanDetail } from "@/lib/reports/vanReport";

const money = (value: number) => dzMoney(value, 2);
const ratio = (numerator: number, denominator: number) => denominator > 0 ? `${dz(100 * numerator / denominator, 1)}%` : "—";

function useReport<T>(query: string, version: number) {
  const [result, setResult] = useState<{ query: string; version: number; data: T | null }>();
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    fetch(`/api/reports?${query}`, { cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Report request failed");
        return response.json() as Promise<T>;
      })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ query, version, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ query, version, data: null });
      });
    return () => controller.abort();
  }, [query, version, retry]);

  const current = result?.query === query && result.version === version ? result : undefined;
  return {
    data: current?.data,
    loading: !!query && !current,
    error: current?.data === null,
    refresh: () => {
      setResult(undefined);
      setRetry((value) => value + 1);
    },
  };
}

function Panel({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-4">
      <h2 className="mb-4 flex items-center gap-2.5 text-sm font-black">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--gold-wash) text-(--gold-text)">
          <Icon size={16} aria-hidden />
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function ReportState({ message, retry, retryLabel }: { message: string; retry?: () => void; retryLabel?: string }) {
  return (
    <div role={retry ? "alert" : "status"} className="rounded-2xl border border-dashed border-(--border-default) p-6 text-center text-sm text-(--text-secondary)">
      {message}
      {retry && <button type="button" onClick={retry} className="ms-3 font-black text-(--gold-text) underline">{retryLabel}</button>}
    </div>
  );
}

const PAGE_SIZE = 10;
type TableRow = { id: string; cells: ReactNode[] };

function ReportTable({ columns, rows }: { columns: string[]; rows: TableRow[] }) {
  const t = useTranslations("reports");
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  const start = current * PAGE_SIZE;
  if (!rows.length) return <EmptyState icon={<Inbox size={24} />} title={t("empty")} />;

  return (
    <>
      <div className="table-shell">
        <table className="w-full">
          <thead><tr>{columns.map((column) => <th key={column} scope="col" className="whitespace-nowrap">{column}</th>)}</tr></thead>
          <tbody>
            {rows.slice(start, start + PAGE_SIZE).map(({ id, cells }) => (
              <tr key={id}>
                {cells.map((cell, index) => (
                  <td key={index} className={index === 0 ? "min-w-28 font-bold" : "whitespace-nowrap tabular-nums"}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {last > 0 && (
        <div className="mt-2 flex items-center justify-between gap-2 text-xs font-bold text-(--text-secondary)">
          <span aria-live="polite">{t("rowRange", { start: start + 1, end: Math.min(start + PAGE_SIZE, rows.length), total: rows.length })}</span>
          <div className="flex gap-1">
            <button type="button" aria-label={t("previous")} disabled={current === 0} onClick={() => setPage(current - 1)} className="grid size-11 place-items-center rounded-lg border border-(--border-default) disabled:opacity-35"><ChevronLeft size={16} className="rtl:rotate-180" /></button>
            <button type="button" aria-label={t("next")} disabled={current === last} onClick={() => setPage(current + 1)} className="grid size-11 place-items-center rounded-lg border border-(--border-default) disabled:opacity-35"><ChevronRight size={16} className="rtl:rotate-180" /></button>
          </div>
        </div>
      )}
    </>
  );
}

function Metric({ label, value, icon: Icon, accent }: { label: string; value: string; icon: LucideIcon; accent: string }) {
  return <KpiCard label={label} value={value} icon={<Icon size={17} />} accent={accent} compact valueClassName="whitespace-normal! text-clip! break-words leading-tight" />;
}

function AmountFacts({ facts }: { facts: [string, string | number][] }) {
  return (
    <dl className="divide-y divide-(--border-default)">
      {facts.map(([label, value]) => (
        <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
          <dt className="text-(--text-secondary)">{label}</dt>
          <dd className="break-words text-end font-black tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function VanReport({ detail }: { detail: VanDetail }) {
  const t = useTranslations("reports");
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: BUSINESS_TZ });
  const dateShort = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: BUSINESS_TZ });
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_TZ });
  const routeTotals = detail.routes.reduce((totals, route) => ({
    planned: totals.planned + route.planned,
    visited: totals.visited + route.visited,
    sold: totals.sold + route.sold,
    skipped: totals.skipped + route.skipped,
  }), { planned: 0, visited: 0, sold: 0, skipped: 0 });

  return (
    <div className="min-w-0 space-y-4" data-testid="van-report">
      <header className="flex min-w-0 flex-wrap items-center gap-3 rounded-2xl border border-(--border-default) bg-[linear-gradient(130deg,var(--gold-wash),var(--bg-overlay)_60%)] p-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-gradient-brand text-(--brand-contrast)"><Truck size={24} aria-hidden /></span>
        <div className="min-w-0">
          <h2 className="break-words text-2xl font-black">{detail.van.name}</h2>
          <div className="flex flex-wrap gap-x-3 text-sm text-(--text-secondary)">
            {detail.van.matricule && <bdi className="font-mono">{detail.van.matricule}</bdi>}
            <span>{detail.van.user?.fullName ?? t("unassigned")}</span>
            {!detail.van.isActive && <span>{t("inactive")}</span>}
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-7">
        <Metric label={t("revenue")} value={money(detail.total)} icon={BarChart3} accent="bg-(--gold-wash) text-(--gold-text)" />
        <Metric label={t("salesCount")} value={dz(detail.sales)} icon={ShoppingCart} accent="bg-sky-500/15 text-sky-600" />
        <Metric label={t("grossProfit")} value={money(detail.profit)} icon={Wallet} accent="bg-emerald-500/15 text-emerald-600" />
        <Metric label={t("expenses")} value={money(detail.expenses)} icon={Receipt} accent="bg-orange-500/15 text-orange-600" />
        <Metric label={t("afterExpenses")} value={money(detail.profit - detail.expenses)} icon={Wallet} accent="bg-(--gold-wash) text-(--gold-text)" />
        <Metric label={t("paidAtSale")} value={money(detail.paid)} icon={Wallet} accent="bg-sky-500/15 text-sky-600" />
        <Metric label={t("hours")} value={dz(detail.hours, 1)} icon={Clock} accent="bg-violet-500/15 text-violet-600" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title={t("trend")} icon={BarChart3}>
          {detail.trend.length ? (
            <TrendChart
              rtl={locale === "ar"}
              data={detail.trend.map((point) => ({ ...point, label: dateShort.format(new Date(point.day)) }))}
              revenueLabel={t("revenue")}
              profitLabel={t("grossProfit")}
              money={money}
              minHeight={220}
            />
          ) : <EmptyState icon={<Inbox size={24} />} title={t("empty")} />}
        </Panel>
        <Panel title={t("salesSummary")} icon={Wallet}>
          <AmountFacts facts={[
            [t("cost"), money(detail.cost)],
            [t("grossMargin"), ratio(detail.profit, detail.total)],
            [t("unpaidAtSale"), money(detail.due)],
            [t("paidRate"), ratio(detail.paid, detail.total)],
            [t("averageSale"), detail.sales ? money(detail.total / detail.sales) : "—"],
            [t("clients"), dz(detail.clients.length)],
          ]} />
        </Panel>
      </div>

      <Panel title={`${t("products")} · ${dz(detail.products.length)}`} icon={Package}>
        {detail.top && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-(--gold-wash) px-3 py-2.5 text-sm">
            <Trophy size={17} className="shrink-0 text-(--gold-text)" aria-hidden />
            <span className="text-(--text-secondary)">{t("topByRevenue")}</span>
            <strong className="min-w-0 break-words">{detail.top.name || "—"}</strong>
            <span className="font-black">{money(detail.top.revenue)}</span>
          </div>
        )}
        <ReportTable columns={[t("product"), t("baseQty"), t("revenue"), t("lineProfit"), t("grossMargin")]} rows={detail.products.map((product, index) => ({
          id: String(index),
          cells: [
            <>{product.name || "—"}{product.ref && <bdi className="ms-2 font-mono text-xs text-(--text-secondary)">{product.ref}</bdi>}</>,
            dz(product.qty), money(product.revenue), money(product.profit), ratio(product.profit, product.revenue),
          ],
        }))} />
      </Panel>

      <Panel title={`${t("clients")} · ${dz(detail.clients.length)}`} icon={Users}>
        <ReportTable columns={[t("client"), t("salesCount"), t("revenue"), t("paidAtSale"), t("unpaidAtSale"), t("grossProfit")]} rows={detail.clients.map((client) => ({
          id: client.id,
          cells: [client.name, dz(client.sales), money(client.total), money(client.paid), money(client.total - client.paid), money(client.profit)],
        }))} />
      </Panel>

      <Panel title={`${t("routes")} · ${dz(detail.routes.length)}`} icon={Route}>
        <div className="mb-4 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
          <AmountFacts facts={[[t("workDays"), dz(detail.days)], [t("planned"), dz(routeTotals.planned)], [t("visited"), dz(routeTotals.visited)]]} />
          <AmountFacts facts={[[t("visitRate"), ratio(routeTotals.visited, routeTotals.planned)], [t("soldStops"), dz(routeTotals.sold)], [t("skipped"), dz(routeTotals.skipped)]]} />
        </div>
        <ReportTable columns={[t("date"), t("sector"), t("routeStatus"), t("departure"), t("arrival"), t("hours"), t("planned"), t("visited"), t("soldStops"), t("skipped")]} rows={detail.routes.map((route) => ({
          id: route.id,
          cells: [
            date.format(new Date(route.date)), route.secteur ?? "—",
            t(route.autoClosed ? "autoClosed" : route.status === "CLOSED" ? "closed" : "open"),
            route.startedAt ? clock.format(new Date(route.startedAt)) : "—",
            route.finishedAt ? clock.format(new Date(route.finishedAt)) : "—",
            route.startedAt && route.finishedAt ? dz(Math.max(0, (Date.parse(route.finishedAt) - Date.parse(route.startedAt)) / 3_600_000), 1) : "—",
            dz(route.planned), dz(route.visited), dz(route.sold), dz(route.skipped),
          ],
        }))} />
      </Panel>

      <div className="grid gap-4 2xl:grid-cols-2">
        <Panel title={t("salesHistory")} icon={ShoppingCart}>
          <ReportTable columns={[t("document"), t("date"), t("client"), t("revenue"), t("paidAtSale"), t("grossProfit")]} rows={detail.transactions.map((sale) => ({
            id: sale.id,
            cells: [<bdi key="number">{sale.number}</bdi>, date.format(new Date(sale.date)), sale.client ?? "—", money(sale.total), money(sale.paid), money(sale.profit)],
          }))} />
        </Panel>
        <Panel title={t("expenseHistory")} icon={Receipt}>
          <ReportTable columns={[t("expense"), t("date"), t("expenseType"), t("amount")]} rows={detail.expenseRows.map((row) => ({
            id: row.id,
            cells: [row.label, date.format(new Date(row.date)), row.type ?? "—", money(row.amount)],
          }))} />
        </Panel>
      </div>
    </div>
  );
}

export function ReportsClient() {
  const t = useTranslations("reports");
  const dashboard = useTranslations("dashboard");
  const locale = useLocale();
  const version = useDataVersion();
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [selected, setSelected] = useState<string>();
  const [today] = useState(() => {
    const [year, month, day] = reportDay.format(new Date()).split("-").map(Number);
    return new Date(year, month - 1, day);
  });
  const dates = range ? `&${new URLSearchParams(range)}` : "";
  const fleet = useReport<FleetVan[]>(`report=fleet${dates}`, version);
  const vans = fleet.data ?? [];
  const current = vans.find((van) => van.id === selected) ?? vans[0];
  const report = useReport<VanDetail>(current ? `report=van-detail&van=${encodeURIComponent(current.id)}${dates}` : "", version);
  const fleetTotals = vans.reduce((totals, van) => ({
    revenue: totals.revenue + van.total,
    sales: totals.sales + van.sales,
    paid: totals.paid + van.paid,
    expenses: totals.expenses + van.expenses,
  }), { revenue: 0, sales: 0, paid: 0, expenses: 0 });
  const peak = Math.max(0, ...vans.map((van) => van.total));

  return (
    <div className="mx-auto min-w-0 max-w-[112rem] space-y-4 p-3 sm:p-5 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black">{t("fleet")}</h1>
          {!range && <p className="mt-1 text-sm text-(--text-secondary)">{t("allTime")}</p>}
        </div>
        <RangePicker
          value={range}
          now={today}
          locale={locale}
          onApply={(from, to) => setRange({ from, to })}
          onClear={() => setRange(null)}
          labels={{
            btn: dashboard("rangeBtn"), title: dashboard("rangeTitle"), from: dashboard("rangeFrom"), to: dashboard("rangeTo"),
            apply: dashboard("rangeApply"), clear: dashboard("rangeClear"), days: (n) => dashboard("rangeDays", { n }),
            today: dashboard("rangeToday"), yesterday: dashboard("rangeYesterday"), last7: dashboard("range7"), last30: dashboard("range30"),
            thisMonth: dashboard("rangeThisMonth"), lastMonth: dashboard("rangeLastMonth"), thisYear: dashboard("rangeThisYear"),
            invalid: dashboard("rangeInvalid"), max: dashboard("rangeMax"),
          }}
        />
      </header>

      {fleet.loading && <ReportState message={t("loading")} />}
      {fleet.error && <ReportState message={t("loadError")} retry={fleet.refresh} retryLabel={t("retry")} />}
      {fleet.data && !vans.length && <ReportState message={t("noVans")} />}

      {!!vans.length && (
        <>
          <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 xl:grid-cols-4">
            <Metric label={t("fleetRevenue")} value={money(fleetTotals.revenue)} icon={BarChart3} accent="bg-(--gold-wash) text-(--gold-text)" />
            <Metric label={t("salesCount")} value={dz(fleetTotals.sales)} icon={ShoppingCart} accent="bg-sky-500/15 text-sky-600" />
            <Metric label={t("paidAtSale")} value={money(fleetTotals.paid)} icon={Wallet} accent="bg-emerald-500/15 text-emerald-600" />
            <Metric label={t("expenses")} value={money(fleetTotals.expenses)} icon={Receipt} accent="bg-orange-500/15 text-orange-600" />
          </div>
          <Panel title={`${t("vans")} · ${dz(vans.length)}`} icon={Truck}>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">
              {vans.map((van) => (
                <button
                  key={van.id}
                  type="button"
                  aria-pressed={current?.id === van.id}
                  data-testid={`van-${van.id}`}
                  onClick={() => setSelected(van.id)}
                  className={cn(
                    "min-w-0 rounded-xl border p-3 text-start transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--brand-500)",
                    current?.id === van.id
                      ? "border-(--brand-500) bg-(--gold-wash)"
                      : "border-(--border-default) bg-(--bg-surface) hover:border-(--brand-500)"
                  )}
                >
                  <span className="flex items-start gap-2">
                    <Truck size={16} className="mt-0.5 shrink-0 text-(--gold-text)" aria-hidden />
                    <span className="min-w-0 flex-1 break-words font-black">{van.name}</span>
                    {!van.isActive && <span className="text-xs text-(--text-secondary)">{t("inactive")}</span>}
                  </span>
                  <span className="mt-1 flex flex-wrap gap-x-2 break-words text-xs text-(--text-secondary)">
                    {van.matricule && <bdi className="font-mono">{van.matricule}</bdi>}
                    <span>{van.user?.fullName ?? t("unassigned")}</span>
                  </span>
                  <span className="mt-3 block break-words text-lg font-black tabular-nums">{money(van.total)}</span>
                  <span className="mt-1 block text-xs text-(--text-secondary)">{t("documentsCount", { count: van.sales })}</span>
                  <span className="mt-3 block h-1 overflow-hidden rounded-full bg-(--bg-sunken)" aria-hidden>
                    <span className="block h-full rounded-full bg-gradient-brand" style={{ width: `${peak ? 100 * Math.max(0, van.total) / peak : 0}%` }} />
                  </span>
                </button>
              ))}
            </div>
          </Panel>

          {report.loading && <ReportState message={t("loading")} />}
          {report.error && <ReportState message={t("loadError")} retry={report.refresh} retryLabel={t("retry")} />}
          {report.data && <VanReport key={report.data.van.id + dates} detail={report.data} />}
        </>
      )}
    </div>
  );
}
