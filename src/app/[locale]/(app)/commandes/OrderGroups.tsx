"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, Check, ClipboardCheck, History, Package, Printer, Truck, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ErrText } from "@/components/ui/ErrText";
import { OrderCartonQuantity } from "@/components/sales/OrderCartonQuantity";
import { OrderLoadAllocations, orderLoadAllocations } from "@/components/sales/OrderLoadAllocations";
import type { OrderLoadRow } from "@/lib/sales/order-load";
import { OrderVanButtons } from "@/components/sales/OrderVanButtons";
import { dzMoney } from "@/lib/format";
import { orderGroupDestinations } from "@/lib/sales/order-group-destinations";
import type { OrderGroupSummary, SavedOrderGroup } from "@/lib/sales/order-groups";

type Labels = Record<string, string>;
type Screen = "review" | "history" | "saved";
type StockSource = "all" | "van" | "depot";
const endpoint = "/api/sales/order-groups";

async function request<T>(url: string, body?: object): Promise<T> {
  const res = await fetch(url, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw data;
  return data;
}

function GroupSummary({ summary, locale, labels, loadContent, source = "all" }: {
  summary: OrderGroupSummary;
  locale: string;
  labels: Labels;
  loadContent?: ReactNode;
  source?: StockSource;
}) {
  const t = useTranslations("commandes.groups");
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const products = [...summary.products].sort((a, b) => a.name.localeCompare(b.name, locale));
  const productById = new Map(products.map((product) => [product.id, product]));
  const depotQuantities = new Map(summary.depotLoad?.products.map(({ productId, quantity }) => [productId, quantity]));
  const destinations = orderGroupDestinations(summary).flatMap((destination) => {
    if (source === "all" || !summary.depotLoad) return [destination];
    const quantities = new Map(
      [...destination.quantities].flatMap(([id, total]) => {
        const depot = depotQuantities.get(id) ?? 0;
        const quantity = source === "depot" ? depot : Math.round((total - depot) * 1000) / 1000;
        return quantity > 0 ? [[id, quantity] as const] : [];
      }),
    );
    return quantities.size ? [{ ...destination, quantities }] : [];
  });
  return (
    <div className="space-y-5">
      <div className="overflow-hidden rounded-2xl border border-(--brand-500)/35 bg-linear-to-br from-(--brand-500)/18 via-(--bg-surface) to-(--bg-overlay) p-4 sm:p-5">
        <div className="mb-4 grid size-10 place-items-center rounded-xl bg-(--brand-400) text-[#251802] shadow-sm">
          <ClipboardCheck size={22} aria-hidden="true" />
        </div>
        <div className="grid grid-cols-3 gap-2">
          {[ [labels.orders, format.format(summary.orders.length)], [labels.products, format.format(products.length)],
            [labels.total, dzMoney(summary.orders.reduce((sum, order) => sum + order.total, 0))] ].map(([label, value]) => (
            <div key={label} className="min-w-0 rounded-xl border border-(--border-default) bg-(--bg-overlay) px-2 py-2.5 sm:px-3">
              <div className="text-xs font-medium text-(--text-secondary)">{label}</div>
              <div className="mt-0.5 break-words text-sm font-extrabold tabular-nums sm:text-lg">{value}</div>
            </div>
          ))}
        </div>
      </div>

      {loadContent ?? <section>
        <h3 className="mb-2 text-sm font-extrabold">{labels.pickList}</h3>
        <div className="space-y-3">
          {destinations.length === 0 && (
            <p className="rounded-xl border border-(--border-default) p-4 text-sm text-(--text-secondary)">
              {t("emptySource")}
            </p>
          )}
          {destinations.map(({ key, name, orders, quantities }) => (
            <section key={key} className="overflow-hidden rounded-2xl border border-(--border-default)">
              <h4 className="flex items-center gap-2 border-b border-(--border-default) bg-(--brand-500)/10 px-3 py-2.5 text-sm font-extrabold sm:px-4">
                <Truck size={17} className="shrink-0 text-(--brand-600)" aria-hidden="true" />
                <span className="min-w-0 flex-1 break-words">{name ?? labels.unassigned}</span>
                <span className="shrink-0 rounded-full bg-(--bg-overlay) px-2 py-1 text-xs">{labels.orders} · {format.format(orders.length)}</span>
              </h4>
              <div className="divide-y divide-(--border-default)">
                {products.filter((product) => quantities.has(product.id)).map((product) => (
                  <div key={product.id} className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-(--brand-500)/12 text-(--brand-600)">
                      <Package size={17} aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="break-words text-sm font-bold">{product.name}</div>
                      {product.reference && <div className="text-xs text-(--text-secondary)">{product.reference}</div>}
                    </div>
                    <div className="max-w-[40%] text-end">
                      <div className="text-sm font-black"><OrderCartonQuantity quantity={quantities.get(product.id) ?? 0} unit={product.unit} pack={product.pack} /></div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </section>}

      <details className="rounded-2xl border border-(--border-default)">
        <summary className="cursor-pointer px-4 py-3 text-sm font-extrabold">{labels.orders} <span className="text-(--text-secondary)">({format.format(summary.orders.length)})</span></summary>
        <ul className="divide-y divide-(--border-default) border-t border-(--border-default)">
          {summary.orders.map((order) => (
            <li key={order.id} className="px-4 py-2.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="break-words font-bold">{order.number}{order.client && <> · {order.client}</>}</div>
                  {order.location && <div className="text-xs text-(--text-secondary)">{order.location}</div>}
                </div>
                <span className="shrink-0 text-xs tabular-nums">{dzMoney(order.total)}</span>
              </div>
              <ul className="mt-2 space-y-1 rounded-lg bg-(--bg-sunken) px-3 py-2 text-xs">
                {order.items.map((item) => {
                  const product = productById.get(item.productId);
                  return (
                    <li key={item.productId} className="flex justify-between gap-2">
                      <span className="min-w-0 break-words">{product?.name}</span>
                      <span className="text-end font-bold"><OrderCartonQuantity quantity={item.quantity} unit={product?.unit} pack={product?.pack} /></span>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function OrderGroups({
  locale, ids, labels, vans, onClear, onConfirmed,
}: { locale: string; ids: string[]; labels: Labels; vans: { id: string; name: string }[]; onClear: () => void; onConfirmed: (ids: string[]) => void }) {
  const t = useTranslations("sales");
  const tg = useTranslations("commandes.groups");
  const [screen, setScreen] = useState<Screen | null>(null);
  const [preview, setPreview] = useState<OrderGroupSummary | null>(null);
  const [groupId, setGroupId] = useState("");
  const [saved, setSaved] = useState<SavedOrderGroup | null>(null);
  const [source, setSource] = useState<StockSource>("all");
  const [history, setHistory] = useState<SavedOrderGroup[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [short, setShort] = useState<{ name: string; need: number; have: number }[]>([]);
  const [stale, setStale] = useState(false);
  const [vanId, setVanId] = useState("");
  const [loadRows, setLoadRows] = useState<OrderLoadRow[] | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const allocations = orderLoadAllocations(loadRows ?? [], choices);
  const blocked = allocations.some((row) => row.invalid || row.vanShort || row.packShort || row.depotShort);
  const canConfirmLoad = !!loadRows?.length && !blocked;
  const versions = preview ? Object.fromEntries(preview.orders.map((order) => [order.id, order.version])) : {};
  const van = vans.find((item) => item.id === vanId);
  const reviewSummary = preview && van
    ? { ...preview, orders: preview.orders.map((order) => ({ ...order, location: van.name, locationId: van.id })) }
    : preview;
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

  function clearError() {
    setError(null);
    setShort([]);
    setStale(false);
  }

  function showError(cause: unknown) {
    const failure = cause as { error?: string; short?: { name: string; need: number; have: number }[] } | null;
    setStale(failure?.error === "order_changed");
    setError(failure?.error === "order_changed" ? labels.changed
      : failure?.error === "insufficient_stock" ? labels.stockShort : failure?.error ?? labels.error);
    setShort(failure?.short ?? []);
  }

  async function review() {
    if (busy || ids.length === 0) return;
    setScreen("review");
    setPreview(null);
    setVanId("");
    setLoadRows(null);
    setChoices({});
    clearError();
    setBusy(true);
    try {
      const result = await request<{ id: string; summary: OrderGroupSummary }>(endpoint, { action: "preview", ids });
      setGroupId(result.id);
      setPreview(result.summary);
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function selectVan(id: string) {
    if (busy || !preview || stale) return;
    setVanId(id);
    setLoadRows(null);
    setChoices({});
    clearError();
    if (!id) return;
    setBusy(true);
    try {
      const result = await request<{ rows: OrderLoadRow[] }>(endpoint, { action: "load-preview", vanId: id, versions });
      setLoadRows(result.rows);
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (busy || !preview || (van && !canConfirmLoad)) return;
    setBusy(true);
    clearError();
    try {
      const result = await request<SavedOrderGroup>(endpoint, {
        action: "confirm", id: groupId, vanId: van?.id, versions,
        fromVan: van ? Object.fromEntries(allocations.map(({ row, selected }) => [row.productId, selected])) : undefined,
      });
      setSource("all");
      setSaved(result);
      setScreen("saved");
      onConfirmed(result.summary.orders.map((order) => order.id));
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function loadHistory(cursor?: string) {
    if (busy) return;
    setScreen("history");
    clearError();
    if (!cursor) {
      setHistory([]);
      setNext(null);
    }
    setBusy(true);
    try {
      const result = await request<{ groups: SavedOrderGroup[]; next: string | null }>(cursor ? `${endpoint}?before=${encodeURIComponent(cursor)}` : endpoint);
      setHistory((previous) => cursor ? [...previous, ...result.groups] : result.groups);
      setNext(result.next);
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => void loadHistory()} aria-haspopup="dialog" className="inline-flex min-h-10 items-center gap-2 rounded-full border border-(--border-default) bg-(--bg-overlay) px-3 text-xs font-bold hover:border-(--brand-500)">
        <History size={16} aria-hidden="true" />
        {labels.history}
      </button>
      {ids.length > 0 && (
        <div className="fixed inset-x-4 bottom-[max(4.5rem,calc(env(safe-area-inset-bottom)+4.25rem))] z-40 flex items-center justify-between gap-2 rounded-2xl border border-(--brand-500) bg-(--bg-overlay) px-3 py-2 shadow-[0_12px_32px_-8px_var(--brand-500)] md:bottom-6 md:mx-auto md:max-w-lg print:hidden">
          <span className="text-xs font-bold">{labels.selected.replace("{n}", format.format(ids.length))}</span>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" onClick={onClear} aria-label={labels.clear}>
              <X size={16} aria-hidden="true" />
            </Button>
            <Button type="button" onClick={() => void review()} aria-haspopup="dialog">
              <ClipboardCheck size={16} className="me-1.5 shrink-0" aria-hidden="true" />{labels.confirm}
            </Button>
          </div>
        </div>
      )}
      <Modal
        open={screen !== null}
        onClose={() => setScreen(null)}
        locked={busy}
        title={screen === "review" ? labels.review : screen === "saved" ? labels.saved : labels.history}
        icon={screen === "history" ? <History size={20} /> : <ClipboardCheck size={20} />}
        width="lg"
        footer={screen === "review" && preview && !stale ? (
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2 sm:flex sm:justify-end">
            <Button variant="secondary" disabled={busy} onClick={() => setScreen(null)}>{t("cancel")}</Button>
            <Button disabled={busy || (!!van && !canConfirmLoad)} onClick={() => void confirm()} className="min-h-11">
              <Check size={17} className="me-1.5" aria-hidden="true" />{busy ? labels.loading : van ? (allocations.some(({ remaining }) => remaining > 0) ? t("confirmLoad") : t("loadConfirmReserve")) : labels.confirm}
            </Button>
          </div>
        ) : screen === "saved" && saved ? (
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="ghost" onClick={() => void loadHistory()}>
              <ArrowLeft size={16} className="me-1.5 rtl:rotate-180" aria-hidden="true" />{labels.history}
            </Button>
            <div className="flex flex-wrap gap-2">
              {!!saved.summary.depotLoad?.products.length && (
                <a href={`/${locale}/commandes/groups/${saved.id}/depot`} target="_blank" rel="noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-(--brand-500) px-4 text-sm font-extrabold text-(--brand-contrast)">
                  <Truck size={17} aria-hidden="true" />{tg("printDepot")}
                </a>
              )}
              <a
                href={`/${locale}/commandes/groups/${saved.id}/doc`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-(--border-default) px-4 text-sm font-extrabold"
              >
                <Printer size={17} aria-hidden="true" />{labels.printBatch}
              </a>
            </div>
          </div>
        ) : undefined}
      >
        {screen === "review" && <p className="mb-4 text-sm leading-relaxed text-(--text-secondary)">{labels.explanation}</p>}
        {error && (
          <div role="alert" className="mb-4 space-y-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm">
            <p><ErrText code={error} /></p>
            {short.map((item) => (
              <p key={item.name} className="text-xs">{item.name} · {labels.required} {format.format(item.need)} · {labels.available} {format.format(item.have)}</p>
            ))}
            {screen === "review" && (stale || !preview) && <Button onClick={() => void review()} disabled={busy}>{labels.retry}</Button>}
            {screen === "history" && <Button onClick={() => void loadHistory(next ?? undefined)} disabled={busy}>{labels.retry}</Button>}
          </div>
        )}
        {busy && <p role="status" className="mb-3 text-sm text-(--text-secondary)">{labels.loading}</p>}
        {screen === "review" && reviewSummary && (
          <div className="space-y-4">
            {vans.length > 0 && (
              <section className="space-y-2 rounded-2xl border border-(--brand-500)/30 bg-(--gold-wash) p-3">
                <h3 className="text-sm font-black">{t("loadPickVan")}</h3>
                <p className="text-xs text-(--text-secondary)">{tg("vanTransferHint")}</p>
                <OrderVanButtons vans={vans} selected={vanId} label={t("vanLabel")} disabled={busy}
                  onSelect={(id) => void selectVan(vanId === id ? "" : id)} />
              </section>
            )}
            <GroupSummary summary={reviewSummary} labels={labels} locale={locale} loadContent={van ? (
              <section className="space-y-3">
                <h3 className="flex items-center gap-2 text-sm font-black">
                  <Truck size={18} className="text-(--brand-600)" aria-hidden="true" />
                  {labels.pickList} · <bdi>{van.name}</bdi>
                </h3>
                {loadRows && <OrderLoadAllocations allocations={allocations} busy={busy}
                  onChange={(id, value) => setChoices((previous) => ({ ...previous, [id]: value }))} />}
                {!busy && error && !stale && <Button variant="secondary" onClick={() => void selectVan(van.id)}>{t("loadRefresh")}</Button>}
              </section>
            ) : undefined} />
          </div>
        )}
        {screen === "saved" && saved && (
          <>
            <p className="mb-3 text-sm text-(--text-secondary)">{dates.format(new Date(saved.createdAt))} · {saved.id.slice(0, 8).toUpperCase()}</p>
            {saved.summary.depotLoad && (
              <div role="group" aria-label={tg("stockSource")} className="mb-4 grid grid-cols-1 gap-1 rounded-xl border border-(--border-default) bg-(--bg-sunken) p-1 min-[360px]:grid-cols-3">
                {(["all", "van", "depot"] as const).map((value) => {
                  const Icon = value === "van" ? Truck : value === "depot" ? Package : ClipboardCheck;
                  return (
                    <button key={value} type="button" aria-pressed={source === value} onClick={() => setSource(value)}
                      className={`flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-center text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--brand-500) sm:text-sm ${source === value
                        ? "bg-(--brand-500) text-(--brand-contrast) shadow-sm"
                        : "text-(--text-secondary) hover:bg-(--bg-overlay)"}`}>
                      <Icon size={16} className="shrink-0" aria-hidden="true" />
                      {tg(value === "all" ? "sourceAll" : value === "van" ? "sourceVan" : "sourceDepot")}
                    </button>
                  );
                })}
              </div>
            )}
            <GroupSummary summary={saved.summary} labels={labels} locale={locale} source={source} />
          </>
        )}
        {screen === "history" && (
          <div className="space-y-2">
            {!busy && !error && history.length === 0 && <p className="text-sm text-(--text-secondary)">{labels.empty}</p>}
            {history.map((group) => (
              <button
                key={group.id}
                type="button"
                onClick={() => { setSource("all"); setSaved(group); setScreen("saved"); }}
                disabled={busy}
                className="flex w-full items-center gap-3 rounded-2xl border border-(--border-default) bg-(--bg-surface) p-3 text-start hover:border-(--brand-500)"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-(--brand-500)/15"><ClipboardCheck size={20} aria-hidden="true" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-extrabold">{dates.format(new Date(group.createdAt))}</span>
                  <span className="block text-xs text-(--text-secondary)">{labels.orders} {format.format(group.summary.orders.length)} · {labels.products} {format.format(group.summary.products.length)}</span>
                </span>
                <span className="text-xs font-bold tabular-nums text-(--text-secondary)">{group.id.slice(0, 8).toUpperCase()}</span>
              </button>
            ))}
            {next && !error && <Button variant="ghost" disabled={busy} onClick={() => void loadHistory(next)}>{labels.more}</Button>}
          </div>
        )}
      </Modal>
    </>
  );
}
