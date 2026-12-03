"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowDownRight, ArrowLeft, ArrowUpRight, BarChart3, ChevronDown, ClipboardList, Package, ReceiptText, Route, Target, Truck, UsersRound, Wallet } from "lucide-react";
import { ProductThumb } from "@/components/products/ProductThumb";
import { goPage } from "@/lib/sync/client";
import { dzMoney } from "@/lib/format";
import type { loadDriverObjective } from "@/lib/employees/service";
import type { VanStatistics, VanStatisticsPeriod, VanStatisticsSummary } from "@/lib/livreur/van-statistics";
import { cn } from "@/lib/utils";

const periods = ["day", "week", "month"] as const;
const zone = "Africa/Algiers";
const card = "min-w-0 rounded-[1.4rem] border border-(--border-default) bg-(--bg-overlay) p-4 sm:p-5";
const outcomes = [
  { status: "sold", dot: "bg-emerald-500", chip: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  { status: "visited", dot: "bg-amber-500", chip: "bg-amber-500/15 text-amber-800 dark:text-amber-300" },
  { status: "skipped", dot: "bg-rose-500", chip: "bg-rose-500/12 text-rose-700 dark:text-rose-300" },
  { status: "remaining", dot: "bg-neutral-400", chip: "bg-(--bg-sunken) text-(--text-secondary)" },
] as const;

function SalesTrend({ summary, period, locale }: { summary: VanStatisticsSummary; period: VanStatisticsPeriod; locale: string }) {
  const t = useTranslations("vanStatistics");
  const [metric, setMetric] = useState<"total" | "count">("total");
  const [index, setIndex] = useState<number | null>(null);
  const { trend } = summary;
  const amount = (value: number) => metric === "total" ? dzMoney(value) : new Intl.NumberFormat(locale).format(value);
  const previousKey = metric === "total" ? "previousTotal" : "previousCount";
  const active = index ?? trend.reduce((last, bucket, i) => bucket.count > 0 || bucket.previousCount > 0 ? i : last, 0);
  const activeBucket = trend[active];
  const max = Math.max(1, ...trend.flatMap((bucket) => [bucket[metric], bucket[previousKey]]));
  const hour = new Intl.DateTimeFormat(locale, { timeZone: zone, hour: "2-digit", hourCycle: "h23" });
  const weekday = new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: "short" });
  const shortDay = new Intl.DateTimeFormat(locale, { timeZone: zone, day: "numeric" });
  const label = (bucket: VanStatisticsSummary["trend"][number]) => {
    const start = new Date(bucket.start);
    if (period === "day") return hour.format(start);
    if (period === "week") return weekday.format(start);
    const first = shortDay.format(start);
    const last = shortDay.format(new Date(bucket.end));
    return first === last ? first : `${first}–${last}`;
  };

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-black"><BarChart3 size={18} aria-hidden="true" className="text-(--brand-600)" />{t("trend")}</h2>
        <div role="group" aria-label={t("trend")} className="flex gap-0.5 rounded-xl bg-(--bg-sunken) p-1">
          {(["total", "count"] as const).map((value) => (
            <button key={value} type="button" aria-pressed={metric === value} onClick={() => setMetric(value)}
              className={cn("min-h-9 rounded-lg px-2.5 text-xs font-extrabold", metric === value && "bg-(--bg-overlay) shadow-sm")}>
              {t(value === "total" ? "trendValue" : "trendCount")}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-(--text-secondary)">
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-(--brand-500)" />{t("currentPeriod")}</span>
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-slate-400" />{t("previousPeriod")}</span>
      </div>
      <div className="mt-2 grid gap-0.5" style={{ gridTemplateColumns: `repeat(${trend.length}, minmax(0, 1fr))` }}>
        {trend.map((bucket, i) => (
          <button key={bucket.start} type="button" aria-pressed={active === i} onClick={() => setIndex(i)}
            aria-label={`${label(bucket)}. ${t("currentPeriod")} ${amount(bucket[metric])}. ${t("previousPeriod")} ${amount(bucket[previousKey])}`}
            className="min-w-0 space-y-1 rounded-md px-0.5 focus-visible:outline-2 focus-visible:outline-(--brand-500)">
            <div className={cn("flex h-24 items-end justify-center gap-0.5 rounded-lg border-b border-(--border-subtle) px-0.5 pt-1 sm:h-32", active === i && "bg-(--brand-500)/8")}>
              {([bucket[metric], bucket[previousKey]]).map((value, j) => (
                <span key={j} aria-hidden="true" className={cn("w-2/5 max-w-6 rounded-t-md transition-[height]", j === 0 ? "bg-(--brand-500)" : "bg-slate-400/85")}
                  style={{ height: value > 0 ? `${Math.max(5, value / max * 100)}%` : 0 }} />
              ))}
            </div>
            <bdi className={cn("block min-h-5 truncate text-[10px]", active === i ? "font-black text-(--brand-600)" : "font-semibold text-(--text-secondary)")}>{label(bucket)}</bdi>
          </button>
        ))}
      </div>
      <div aria-live="polite" className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-(--bg-sunken) px-3 py-2 text-xs">
        <bdi className="font-extrabold">{label(activeBucket)}</bdi>
        <span className="font-bold">{t("currentPeriod")} <bdi>{amount(activeBucket[metric])}</bdi></span>
        <span className="text-(--text-secondary)">{t("previousPeriod")} <bdi>{amount(activeBucket[previousKey])}</bdi></span>
      </div>
    </section>
  );
}

function TourProgress({ summary, period, format }: {
  summary: VanStatisticsSummary; period: VanStatisticsPeriod; format: Intl.NumberFormat;
}) {
  const t = useTranslations("vanStatistics");
  const ratio = summary.planned ? Math.round(summary.visited / summary.planned * 100) : 0;
  return (
    <section className={card}>
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-(--brand-500)/15 text-(--brand-600)"><Route size={19} aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-black">{t(period === "day" ? "currentTour" : "periodTours")}</h2>
          {summary.tourName && <p className="break-words text-xs text-(--text-secondary)">{summary.tourName}</p>}
          {period !== "day" && <p className="text-xs text-(--text-secondary)">{t("tourCount", { count: summary.tourCount })}</p>}
        </div>
        <bdi className="shrink-0 text-2xl font-black tabular-nums" dir="ltr">{format.format(summary.visited)}/{format.format(summary.planned)}</bdi>
      </div>
      <div className="mt-3 flex justify-between gap-2 text-xs font-semibold text-(--text-secondary)">
        <span>{summary.planned ? t("visited") : t("noStops")}</span>
        {summary.planned > 0 && <bdi>{format.format(ratio)}%</bdi>}
      </div>
      {summary.planned > 0 && (
        <>
          <div role="progressbar" aria-label={t("visited")} aria-valuenow={summary.visited} aria-valuemin={0} aria-valuemax={summary.planned}
            className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-(--bg-sunken)">
            {outcomes.map(({ status, dot }) => (
              <div key={status} className={dot} style={{ width: `${summary.outcomes[status] / summary.planned * 100}%` }} />
            ))}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-1.5">
            {outcomes.map(({ status, dot }) => (
              <div key={status} className="flex items-center justify-between gap-1 rounded-lg bg-(--bg-sunken) px-2 py-2">
                <dt className="flex items-center gap-1.5 text-[11px] font-semibold"><span className={cn("size-1.5 shrink-0 rounded-full", dot)} />{t(`stop.${status}`)}</dt>
                <dd className="text-xs font-black tabular-nums">{format.format(summary.outcomes[status])}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {summary.itinerary.length > 0 && (
        <details className="group mt-3 rounded-xl border border-(--border-default)">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-xs font-extrabold [&::-webkit-details-marker]:hidden">
            {t("itinerary")} <ChevronDown size={16} className="transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <ol className="divide-y divide-(--border-subtle) border-t border-(--border-subtle)">
            {summary.itinerary.map((stop, i) => (
              <li key={stop.id} className="flex items-center gap-2 px-3 py-2">
                <span className="text-xs tabular-nums text-(--text-secondary)">{format.format(i + 1)}</span>
                <bdi className="min-w-0 flex-1 break-words text-xs font-bold">{stop.name}</bdi>
                <span className={cn("shrink-0 rounded-md px-1.5 py-1 text-[10px] font-bold", outcomes.find((item) => item.status === stop.status)?.chip)}>{t(`stop.${stop.status}`)}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

function DebtSummary({ debt, format, dateLabel }: {
  debt: VanStatisticsSummary["debt"]; format: Intl.NumberFormat; dateLabel: (date: string) => string;
}) {
  const t = useTranslations("vanStatistics.debt");
  const ts = useTranslations("vanStatistics");
  const [expanded, setExpanded] = useState(false);
  const rows = expanded ? debt.documents : debt.documents.slice(0, 5);

  return (
    <section className={card}>
      <h2 className="flex items-center gap-2 text-base font-black">
        <Wallet size={18} aria-hidden="true" className="text-(--brand-600)" />{t("title")}
      </h2>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([
          ["accountDue", dzMoney(debt.accountDue, 2)],
          ["documentDue", dzMoney(debt.documentDue, 2)],
          ["collected", dzMoney(debt.collected, 2)],
          ["customers", format.format(debt.customers)],
        ] as const).map(([label, value]) => (
          <div key={label} className={cn("min-w-0 rounded-xl px-3 py-2", label === "accountDue" ? "bg-(--brand-500)/12" : "bg-(--bg-sunken)")}>
            <dt className="text-xs font-semibold text-(--text-secondary)">{t(label)}</dt>
            <dd className="mt-1 wrap-anywhere text-sm font-black tabular-nums sm:text-base"><bdi>{value}</bdi></dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 flex items-center justify-between gap-2">
        <h3 className="text-sm font-black">{t("documents")}</h3>
        <bdi className="rounded-lg bg-(--bg-sunken) px-2 py-1 text-xs font-bold">{format.format(debt.documents.length)}</bdi>
      </div>
      {rows.length ? (
        <>
          <p className="mt-1 text-xs leading-relaxed text-(--text-secondary)">{t("paymentNote")}</p>
          <ul className="mt-2 divide-y divide-(--border-subtle)">
            {rows.map((document) => (
              <li key={document.id} className="flex items-center gap-2.5 py-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--bg-sunken) text-(--brand-600)"><ReceiptText size={16} aria-hidden="true" /></span>
                <div className="min-w-0 flex-1">
                  <bdi className="block wrap-anywhere text-sm font-bold">{document.client}</bdi>
                  <p className="mt-0.5 flex flex-wrap gap-x-1.5 text-[11px] text-(--text-secondary)">
                    <span>{t(document.kind === "INVOICE" ? "invoice" : document.kind === "DELIVERY" ? "delivery" : "ticket")}</span>
                    <bdi>{document.number}</bdi><bdi>{dateLabel(document.date)}</bdi>
                  </p>
                </div>
                <bdi className="min-w-0 max-w-[43%] wrap-anywhere text-end text-xs font-black tabular-nums sm:text-sm">{dzMoney(document.due, 2)}</bdi>
              </li>
            ))}
          </ul>
          {debt.documents.length > 5 && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-(--bg-sunken) text-xs font-extrabold">
              {ts(expanded ? "showFewer" : "showMore")} <ChevronDown size={15} className={cn(expanded && "rotate-180")} aria-hidden="true" />
            </button>
          )}
        </>
      ) : <p className="py-4 text-center text-sm text-(--text-secondary)">{t("empty")}</p>}
    </section>
  );
}

function TopClients({ clients, format }: { clients: VanStatisticsSummary["topClients"]; format: Intl.NumberFormat }) {
  const t = useTranslations("vanStatistics");
  return (
    <section className={card}>
      <h2 className="flex items-center gap-2 text-base font-black">
        <UsersRound size={18} aria-hidden="true" className="text-(--brand-600)" />{t("topClients")}
      </h2>
      {clients.length ? (
        <ol className="mt-2 divide-y divide-(--border-subtle)">
          {clients.map((client, index) => (
            <li key={client.id} className="flex items-center gap-2.5 py-2.5">
              <bdi className={cn("grid size-7 shrink-0 place-items-center rounded-lg text-xs font-black tabular-nums",
                index === 0 ? "bg-(--brand-500) text-(--brand-contrast)" : "bg-(--bg-sunken)")}>{format.format(index + 1)}</bdi>
              <bdi className="min-w-0 flex-1 wrap-anywhere text-sm font-bold">{client.name}</bdi>
              <bdi className="max-w-[44%] wrap-anywhere text-end text-xs font-black tabular-nums sm:text-sm">{dzMoney(client.revenue, 2)}</bdi>
            </li>
          ))}
        </ol>
      ) : <p className="py-5 text-center text-sm text-(--text-secondary)">{t("noClientSales")}</p>}
    </section>
  );
}

function TopProducts({ summary, format }: { summary: VanStatisticsSummary; format: Intl.NumberFormat }) {
  const t = useTranslations("vanStatistics");
  const [expanded, setExpanded] = useState(false);
  return (
    <section className={card}>
      <h2 className="flex items-center gap-2 text-base font-black"><Package size={18} aria-hidden="true" className="text-(--brand-600)" />{t("topProducts")}</h2>
      {summary.products.length === 0 ? (
        <p className="py-6 text-center text-sm text-(--text-secondary)">{t("noSales")}</p>
      ) : (
        <>
          <ol className="mt-2 divide-y divide-(--border-subtle)">
            {summary.products.slice(0, expanded ? undefined : 5).map((product, index) => (
              <li key={product.id} className="flex items-center gap-2.5 py-2.5">
                <span className={cn("grid size-7 shrink-0 place-items-center rounded-lg text-xs font-black tabular-nums",
                  index === 0 ? "bg-(--brand-500) text-(--brand-contrast)" : "bg-(--bg-sunken)")}>{format.format(index + 1)}</span>
                {product.image && <ProductThumb name={product.name} images={[product.image]} className="size-10" />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <bdi className="min-w-0 break-words text-sm font-bold">{product.name}</bdi>
                    <bdi className="text-end text-xs font-extrabold tabular-nums">{format.format(product.displayQty)} {product.unit}</bdi>
                  </div>
                  <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-(--bg-sunken)">
                    <div className="h-full rounded-full bg-(--brand-500)" style={{ width: `${product.qty / summary.products[0].qty * 100}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-(--text-secondary)">{t("lineSales")} · <bdi>{dzMoney(product.lineTotal)}</bdi></p>
                </div>
              </li>
            ))}
          </ol>
          {summary.products.length > 5 && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-(--bg-sunken) text-xs font-extrabold">
              {t(expanded ? "showFewer" : "showMore")} <ChevronDown size={15} className={cn(expanded && "rotate-180")} aria-hidden="true" />
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function VanStatisticsClient({ locale, day, vanName, data, objective }: {
  locale: string; day: string; vanName: string; data: VanStatistics;
  objective: Awaited<ReturnType<typeof loadDriverObjective>>;
}) {
  const t = useTranslations("vanStatistics");
  const router = useRouter();
  const [period, setPeriod] = useState<VanStatisticsPeriod>("day");
  const summary = data.periods[period];
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const shortDate = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: zone });
  const dateLabel = (date: string) => shortDate.format(new Date(`${date}T12:00:00Z`));
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
  const bonusRate = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
  const goal = objective?.primaryGoal;
  const goalProgress = objective && goal ? Math.min(1, Math.max(0, objective.sales / goal.target)) : 0;
  const goalPercent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const change = summary.previousTotal > 0 ? (summary.salesTotal - summary.previousTotal) / summary.previousTotal : null;
  const comparison = summary.previousFrom === summary.previousTo
    ? dateLabel(summary.previousFrom)
    : `${dateLabel(summary.previousFrom)} – ${dateLabel(summary.previousTo)}`;
  const metrics = [
    { label: "sales", value: format.format(summary.sales), Icon: ReceiptText },
    { label: "buyingCustomers", value: format.format(summary.buyingCustomers), Icon: UsersRound },
    { label: "averageSale", value: dzMoney(summary.averageSale), Icon: Wallet },
  ] as const;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-3 px-3 pb-[calc(2rem+var(--bottom-chrome)+var(--safe-floor))] pt-3 sm:space-y-4 sm:p-5">
      <header className="flex items-center gap-3">
        <button type="button" aria-label={t("back")} onClick={() => goPage(router, `/${locale}/livreur/${day}/dashboard`)}
          className="grid size-11 shrink-0 place-items-center rounded-2xl border border-(--border-default) bg-(--bg-overlay)">
          <ArrowLeft size={18} aria-hidden="true" className="rtl:rotate-180" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-black leading-tight">{t("title")}</h1>
          <p className="flex items-center gap-1.5 truncate text-xs font-semibold text-(--text-secondary)"><Truck size={13} aria-hidden="true" /><bdi>{vanName}</bdi></p>
        </div>
      </header>

      <div role="group" aria-label={t("period")} className="grid grid-cols-3 gap-1 rounded-2xl border border-(--border-default) bg-(--bg-sunken) p-1">
        {periods.map((item) => (
          <button type="button" key={item} aria-pressed={period === item} onClick={() => setPeriod(item)}
            className={cn("min-h-11 rounded-xl px-1 text-sm font-extrabold", period === item
              ? "bg-(--brand-500) text-(--brand-contrast) shadow-sm"
              : "text-(--text-secondary) hover:bg-(--bg-overlay)")}>
            {t(item)}
          </button>
        ))}
      </div>

      <section className="overflow-hidden rounded-[1.5rem] border border-[#b78d32]/45 bg-linear-to-br from-[#14120f] via-[#242013] to-[#493514] text-[#fff9eb] shadow-lg">
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#f1d286]">
            <h2 className="flex items-center gap-2"><Wallet size={16} aria-hidden="true" />{t("salesTotal")}</h2>
            <bdi>{dateLabel(summary.from)}{summary.from !== data.today && ` – ${dateLabel(data.today)}`}</bdi>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
            <bdi className="break-words text-[clamp(1.6rem,8vw,2.8rem)] font-black leading-tight tabular-nums">{dzMoney(summary.salesTotal)}</bdi>
            {change !== null && (
              <span className={cn("inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-extrabold",
                change < 0 ? "bg-rose-300/14 text-rose-200" : "bg-emerald-300/14 text-emerald-200")}>
                {change < 0 ? <ArrowDownRight size={14} aria-hidden="true" /> : change > 0 ? <ArrowUpRight size={14} aria-hidden="true" /> : null}
                <bdi>{percent.format(change)}</bdi>
              </span>
            )}
          </div>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-1.5 text-[11px] text-[#e9dcc1]">
            <span>{t("previousPeriod")}</span><bdi>{comparison}</bdi><bdi className="font-extrabold">{dzMoney(summary.previousTotal)}</bdi>
          </p>
        </div>
        <dl className="grid grid-cols-3 border-t border-white/12 bg-black/18">
          {metrics.map(({ label, value, Icon }) => (
            <div key={label} className="min-w-0 border-e border-white/12 px-2.5 py-3 last:border-e-0 sm:px-5">
              <dt className="flex items-start gap-1 text-[10px] font-bold text-[#ead6a8] sm:text-xs"><Icon size={13} aria-hidden="true" className="shrink-0" />{t(label)}</dt>
              <dd className="mt-1 break-words text-xs font-black tabular-nums sm:text-base"><bdi>{value}</bdi></dd>
            </div>
          ))}
        </dl>
      </section>

      {objective && goal && (
        <section className={card}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-black"><Target size={18} aria-hidden="true" className="shrink-0 text-(--brand-600)" />{t("monthlyObjective")} <bdi>{bonusRate.format(goal.rateBps / 10_000)}</bdi></h2>
            <bdi className="rounded-lg bg-(--brand-500)/15 px-2.5 py-1 text-sm font-black tabular-nums">{goalPercent.format(goalProgress)}</bdi>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-(--bg-sunken) p-2.5"><dt className="text-xs text-(--text-secondary)">{t("objectiveSales")}</dt><dd className="font-black"><bdi>{dzMoney(objective.sales, 2)}</bdi></dd></div>
            <div className="rounded-xl bg-(--bg-sunken) p-2.5"><dt className="text-xs text-(--text-secondary)">{t("objectiveTarget")}</dt><dd className="font-black"><bdi>{dzMoney(goal.target, 2)}</bdi></dd></div>
          </dl>
          <div role="progressbar" aria-label={t("monthlyObjective")} aria-valuenow={Math.round(goalProgress * 100)} className="mt-3 h-2.5 overflow-hidden rounded-full bg-(--bg-sunken)">
            <div className={cn("h-full rounded-full", goalProgress === 1 ? "bg-emerald-600" : "bg-(--brand-500)")} style={{ width: `${goalProgress * 100}%` }} />
          </div>
          <div className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs font-semibold text-(--text-secondary)">
            <span>{objective.sales >= goal.target ? t("objectiveGoalReached") : t("objectiveRemaining", { amount: dzMoney(goal.target - objective.sales, 2) })}</span>
            <span>{t("objectiveRate")} <bdi>{bonusRate.format(objective.rateBps / 10_000)}</bdi></span>
          </div>
          {objective.nextTarget !== null && objective.nextRateBps !== null && objective.nextTarget > goal.target && (
            <div className="mt-2 flex flex-wrap justify-between gap-1 border-t border-(--border-subtle) pt-2 text-xs font-semibold text-(--text-secondary)">
              <span>{t("objectiveNextTarget")}</span><bdi>{dzMoney(objective.nextTarget, 2)} · {bonusRate.format(objective.nextRateBps / 10_000)}</bdi>
            </div>
          )}
        </section>
      )}
      <DebtSummary key={period} debt={summary.debt} format={format} dateLabel={(date) => shortDate.format(new Date(date))} />
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,.9fr)]">
        <div className="min-w-0 space-y-3">
          <SalesTrend key={period} summary={summary} period={period} locale={locale} />
          <section className={card}>
            <h2 className="flex items-center gap-2 text-base font-black"><ReceiptText size={18} aria-hidden="true" className="text-(--brand-600)" />{t("salesMix")}</h2>
            <dl className="mt-3 grid grid-cols-2 gap-2">
              {([["tickets", summary.tickets], ["deliveries", summary.deliveries]] as const).map(([key, count]) => (
                <div key={key} className="rounded-xl bg-(--bg-sunken) px-3 py-2">
                  <dt className="text-xs font-semibold text-(--text-secondary)">{t(key)}</dt>
                  <dd className="mt-0.5 text-xl font-black tabular-nums">{format.format(count)}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
        <TourProgress summary={summary} period={period} format={format} />
      </div>
      <section className={card}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-black"><ClipboardList size={18} aria-hidden="true" className="text-(--brand-600)" />{t("orders.title")}</h2>
            <p className="mt-1 text-xs text-(--text-secondary)">{t("orders.value")} · <bdi className="font-bold">{dzMoney(summary.orderStats.value)}</bdi></p>
          </div>
          <bdi className="rounded-xl bg-(--brand-500)/15 px-3 py-1 text-xl font-black tabular-nums">{format.format(summary.orderStats.total)}</bdi>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(["draft", "confirmed", "delivered", "cancelled"] as const).map((status) => (
            <div key={status} className="rounded-xl bg-(--bg-sunken) px-3 py-2">
              <dt className="text-xs font-semibold text-(--text-secondary)">{t(`orders.${status}`)}</dt>
              <dd className="mt-0.5 text-lg font-black tabular-nums">{format.format(summary.orderStats[status])}</dd>
            </div>
          ))}
        </dl>
      </section>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <TopClients clients={summary.topClients} format={format} />
        <TopProducts key={period} summary={summary} format={format} />
      </div>
      <p className="px-1 text-xs text-(--text-secondary)">{t("updated")} · <bdi>{new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone: zone }).format(new Date(data.generatedAt))}</bdi></p>
    </div>
  );
}
