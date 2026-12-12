import { TicketProductName } from "@/components/sales/TicketProductName";
import { thermalLabels } from "@/lib/tickets/labels";
import { blockVisible, designSchema, readLibrary, selectDesign, type Block, type Design } from "@/lib/tickets/design";
import { creditBalanceLabel, receiptValues } from "@/lib/tickets/values";
import { CustomBlock } from "@/components/tickets/CustomBlock";
import { Fragment } from "react";
import { dz, dzMoney } from "@/lib/format";
import { BUSINESS_TZ } from "@/lib/format";
import { TicketLogoImage } from "./TicketLogoImage";

/// Shared thermal ticket (80mm paper, 72mm printable), Arabic RTL.
/// Rendered both by the print page (server) and the post-sale preview popup
/// (client) — same component, so preview === printed output.
/// No hooks: safe in server and client components alike.

export type TicketLineVM = {
  name: string;
  qty: number | string;
  reference?: string | null;
  cartonFactor?: number;
  pieceFactor?: number;
  discount?: number;
  baseQty?: number | string | null;
  unitPrice: number | string;
  lineTotal: number | string;
  /// 3pack free-colis line: shown at 0 with a "free" tag, qty kept.
  bonus?: boolean;
};

export type TicketVM = {
  receiptDesign?: string | null;
  channel?: string;
  number: string;
  date: string | Date;
  total: number | string;
  paid: number | string;
  remise?: number | string | null;
  /// Debt before this ticket (computed by the caller: print page reads the
  /// balance after posting, the live preview reads it before).
  oldDebt?: number | string | null;
  newDebt?: number | string | null;
  client?: { name: string; code?: string | null; phone?: string | null; tierName?: string | null } | null;
  location?: { name: string } | null;
  seller?: string | null;
  sellerPhone?: string | null;
  lines: TicketLineVM[];
};

export type TicketCompanyVM = {
  name: string;
  phone?: string | null;
  address?: string | null;
  rc?: string | null;
  nif?: string | null;
  nis?: string | null;
  logoUrl?: string | null;
  ticketPublished?: string | null;
  ticketLogo?: string | null;
};

export type TicketLabels = {
  total: string;
  paid: string;
  due: string;
  remise: string;
  thanks: string;
  seller: string;
  client: string;
  share: string;
  packs: string;
  articles: string;
  oldDebt: string;
  newDebt: string;
  design: string;
  qty: string;
  price: string;
  unitPrice: string;
  /// Share feedback (optional so older call sites keep compiling).
  copied?: string;
  shareFail?: string;
  pdfSaved?: string;
  pdfShared?: string;
  printFail?: string;
  pdfPreview?: string;
  save?: string;
};

const num = (v: number | string | null | undefined): number => Number(v ?? 0);

function fmtDate(d: string | Date, locale: string): string {
  const dt = d instanceof Date ? d : new Date(d);
  // Pinned business timezone — see fmtDT in lib/format.ts (hydration #418).
  return `${dt.toLocaleDateString(locale, { timeZone: BUSINESS_TZ })} · ${dt.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_TZ })}`;
}

/// Pack factor for a line (e.g. 1 carton × [24]): base units per sale unit.
function packFactor(l: TicketLineVM): number {
  const q = num(l.qty);
  const b = num(l.baseQty);
  if (!q || !b) return 1;
  const f = Math.round((b / q) * 1000) / 1000;
  return f > 1 ? f : 1;
}

export function TicketView({
  ticket,
  company,
  width,
  locale,
  labels,
  qrDataUrl,
  lang,
}: {
  ticket: TicketVM;
  company: TicketCompanyVM;
  width: "80";
  locale: string;
  labels: TicketLabels;
  qrDataUrl?: string | null;
  /// Ticket language: "ar" (RTL) or "fr" (LTR). Layout flips via logical
  /// CSS properties; labels come pre-translated.
  lang?: "ar" | "fr";
}) {
  const total = num(ticket.total);
  const paid = num(ticket.paid);
  const remise = num(ticket.remise);
  const due = Math.round((total - paid) * 100) / 100;
  // dzMoney already carries the DA suffix — never append currency again.
  const money = (v: number) => dzMoney(v, 2);
  const packs = ticket.lines.reduce((s, l) => {
    const f = packFactor(l);
    return s + (f > 1 ? num(l.qty) : 0);
  }, 0);
  const showDebts = ticket.client != null && (ticket.oldDebt != null || ticket.newDebt != null);
  const library = readLibrary(company.ticketPublished);
  let design: Design = selectDesign(library, ticket.channel ?? "VAN", due);
  if (ticket.receiptDesign) {
    try {
      const snapshot = designSchema.safeParse(JSON.parse(ticket.receiptDesign));
      if (snapshot.success) design = snapshot.data;
    } catch {
      /* A legacy ticket uses the active design. */
    }
  }
  const language = design.language ?? library.language ?? lang ?? "ar";
  if (language !== lang) {
    lang = language;
    locale = language;
    labels = thermalLabels[lang];
  }
  const values = receiptValues(ticket, company, language);
  const itemMoney = design.showItemCurrency ? dzMoney : dz;
  function content(b: Block) {
    const custom = <CustomBlock block={b} ticket={ticket} values={values} lang={language} showItemCurrency={design.showItemCurrency} />;
    if (
      b.hideZeroDebt || b.fields ||
      b.labels ||
      (b.kind === "footer" && b.text) ||
      (b.kind === "table" && (b.columns || b.details || b.labels || b.tableStyle || b.quantity))
    )
      return custom;
    switch (b.kind) {
      case "logo":
      case "image":
        return (
          <TicketLogoImage logo={b.asset ?? company.ticketLogo} name={company.name} size={b.width} align={b.align} />
        );
      case "space":
        return <div aria-hidden style={{ height: `${b.gap ?? 4}mm` }} />;
      case "divider":
        return b.border ? <hr style={{ border: 0, borderTop: `1px ${b.border} currentColor` }} /> : <Ornament />;
      case "header":
        return (
          <>
            {!/golden\s*wafer/i.test(company.name) && (
              <div className="mt-1 text-lg font-black leading-tight">{company.name}</div>
            )}
            {company.address && <div className="mt-1 text-xs font-semibold opacity-80">{company.address}</div>}
            {company.phone && (
              <div className="text-xs font-black" dir="ltr">
                {company.phone}
              </div>
            )}
          </>
        );
      case "meta":
        return (
          <>
            <div className="flex items-center justify-between gap-1 border-y-[3px] border-double border-black py-1 text-xs">
              <span className="shrink-0 text-xs font-black" dir="ltr">
                N° {ticket.number}
              </span>
              {ticket.location?.name && (
                <span className="min-w-0 flex-1 text-center text-[11px] font-black leading-tight">
                  {ticket.location.name}
                </span>
              )}
              <span className="shrink-0 text-[11px] font-bold tabular-nums">{fmtDate(ticket.date, locale)}</span>
            </div>
          </>
        );
      case "client":
        return (
          <>
            {ticket.client && (
              <div className="mt-1.5 rounded-lg border-2 border-black p-1.5 text-xs">
                <div className="text-sm font-black leading-tight">
                  {labels.client}: <bdi dir="auto">{ticket.client.name}</bdi>
                </div>
                <div className="font-bold opacity-70" dir="ltr">
                  {ticket.client.code ?? ""}
                  {ticket.client.phone ? ` · ${ticket.client.phone}` : ""}
                </div>
                {ticket.client.tierName && <div className="font-bold opacity-70">{ticket.client.tierName}</div>}
              </div>
            )}
          </>
        );
      case "table":
        return (
          <>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-x-0 text-[10px] tabular-nums">
              <span className="border-b border-dashed border-black/10 px-1 pb-0.5 text-start text-[9px] font-black opacity-60">
                {labels.design}
              </span>
              <span
                className="border-b border-dashed border-black/10 border-s border-dotted border-black/10 px-0.5 pb-0.5 text-center text-[9px] font-black opacity-60"
                dir="ltr"
              >
                {labels.unitPrice}
              </span>
              <span className="border-b border-dashed border-black/10 border-s border-dotted border-black/10 px-0.5 pb-0.5 text-center text-[9px] font-black opacity-60">
                {labels.qty}
              </span>
              <span
                className="border-b border-dashed border-black/10 border-s border-dotted border-black/10 px-0.5 pb-0.5 text-center text-[9px] font-black opacity-60"
                dir="ltr"
              >
                {labels.price}
              </span>
              <span
                className="border-b border-dashed border-black/10 border-s border-dotted border-black/10 px-0.5 pb-0.5 text-end text-[9px] font-black opacity-60"
                dir="ltr"
              >
                {labels.total}
              </span>
              {ticket.lines.map((l, i) => {
                const f = packFactor(l);
                const baseQty = num(l.baseQty);
                // Per-piece price from the line total (exact even with remise).
                const perPiece = baseQty > 0 ? num(l.lineTotal) / baseQty : f > 1 ? num(l.unitPrice) / f : 0;
                const lastRow = i === ticket.lines.length - 1;
                const rowBorder = lastRow ? "" : "border-b border-dotted border-black/10";
                return (
                  <Fragment key={i}>
                    <span className={`min-w-0 px-1 py-1 text-start font-black ${rowBorder}`}>
                      <TicketProductName name={l.name} />
                      {l.bonus && (
                        <span className="block text-[9px] font-black uppercase">
                          ★ {lang === "fr" ? "Gratuit" : "مجاني"}
                        </span>
                      )}
                    </span>
                    <span
                      className={`whitespace-nowrap border-s border-dotted border-black/10 px-0.5 py-1 text-center font-black ${rowBorder}`}
                      dir="ltr"
                    >
                      {f > 1 && perPiece > 0 ? itemMoney(perPiece, 2) : "—"}
                    </span>
                    <span
                      className={`whitespace-nowrap border-s border-dotted border-black/10 px-0.5 py-1 text-center font-black ${rowBorder}`}
                      dir="ltr"
                    >
                      {dz(num(l.qty))}
                      {f > 1 ? ` × [${f % 1 === 0 ? f : f.toFixed(2)}]` : ""}
                    </span>
                    <span
                      className={`whitespace-nowrap border-s border-dotted border-black/10 px-0.5 py-1 text-center font-black ${rowBorder}`}
                      dir="ltr"
                    >
                      {itemMoney(num(l.unitPrice), 2)}
                    </span>
                    <span
                      className={`whitespace-nowrap border-s border-dotted border-black/10 px-0.5 py-1 text-end font-black ${rowBorder}`}
                      dir="ltr"
                    >
                      {itemMoney(num(l.lineTotal), 2)}
                    </span>
                  </Fragment>
                );
              })}
            </div>
          </>
        );
      case "packs":
        return (
          <>
            <div className="my-1 border-t border-dashed border-black" />
            {packs > 0 && (
              // Same weight as NET À PAYER (18px / 900). Each "label: value" is an
              // unbreakable unit; when both don't fit on one line (long labels, big
              // numbers) the second drops to its own row instead of squeezing.
              <div className="my-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-y-2 border-black py-1 text-lg font-black leading-tight">
                <span className="whitespace-nowrap">
                  {labels.packs}: <bdi className="tabular-nums">{dz(packs, 0)}</bdi>
                </span>
                <span className="whitespace-nowrap">
                  {labels.articles}: <bdi className="tabular-nums">{ticket.lines.length}</bdi>
                </span>
              </div>
            )}
          </>
        );
      case "totals":
        return (
          <>
            {remise > 0 && (
              <div className="flex items-center justify-between border-b border-dashed border-black/40 pb-0.5 text-xs">
                <span>{labels.remise}</span>
                <span dir="ltr">− {money(remise)}</span>
              </div>
            )}
            {/* ── Summary: net · old debt · paid · new debt (or remaining) ── */}
            <div className="my-1 rounded-lg border-[3px] border-double border-black">
              <div className="flex items-center justify-between gap-2 border-b-2 border-black px-2 py-1.5 text-lg font-black">
                <span className="min-w-0 whitespace-nowrap">{lang === "fr" ? "NET À PAYER" : "الصافي للدفع"}</span>
                <span className="shrink-0 tabular-nums" dir="ltr">
                  {money(total)}
                </span>
              </div>
              {showDebts && (
                <div className="flex items-center justify-between gap-2 border-b border-dashed border-black/60 px-2 py-1 text-sm font-bold">
                  <span className="min-w-0">{num(ticket.oldDebt) < 0 ? creditBalanceLabel(language, "oldDebt") : labels.oldDebt}</span>
                  <span className="shrink-0 tabular-nums" dir="ltr">
                    {money(Math.abs(num(ticket.oldDebt)))}
                  </span>
                </div>
              )}
              <div
                className={`flex items-center justify-between gap-2 px-2 py-1 text-sm font-bold ${showDebts ? "border-b-2 border-black" : "border-b border-dashed border-black/60"}`}
              >
                <span className="min-w-0">{lang === "fr" ? "MONTANT PAYÉ" : "المبلغ المدفوع"}</span>
                <span className="shrink-0 tabular-nums" dir="ltr">
                  {money(paid)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-base font-black">
                <span className="min-w-0">{labels.due}</span>
                <span className="shrink-0 tabular-nums" dir="ltr">
                  {money(due)}
                </span>
              </div>
              {showDebts && (
                <div className="flex items-center justify-between gap-2 border-t border-dashed border-black/60 px-2 py-1 text-sm font-bold">
                  <span className="min-w-0">{num(ticket.newDebt) < 0 ? creditBalanceLabel(language, "newDebt") : labels.newDebt}</span>
                  <span className="shrink-0 tabular-nums" dir="ltr">
                    {money(Math.abs(num(ticket.newDebt)))}
                  </span>
                </div>
              )}
            </div>
          </>
        );
      case "ticketQr":
        return (
          <>
            {qrDataUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qrDataUrl} alt={ticket.number} className="mx-auto h-20 w-20" style={{width:b.width ? `${b.width}%`:undefined,height:"auto",marginLeft:b.align==="left"?0:"auto",marginRight:b.align==="right"?0:"auto"}} />
            )}
          </>
        );
      case "footer":
        return (
          <>
            <div className="mt-1 text-sm font-black tracking-wide">✦ {labels.thanks} ✦</div>
          </>
        );
      default:
        return custom;
    }
  }
  return (
    <div
      dir={lang === "fr" ? "ltr" : "rtl"}
      className="ticket bg-white text-black"
      style={{ width: `${width}mm`, fontFamily: "inherit" }}
    >
      {/* 80mm roll: ~72mm printable → 4mm side padding keeps every edge off the head's dead zone */}
      <div className="text-center" style={{ padding: "2mm 4mm" }}>
        {/* ── Header: brand hero (truck + wordmark), then contact ── */}
        {design.blocks
          .filter((b) => blockVisible(b, { ...ticket, channel: ticket.channel ?? "VAN" }))
          .map((b) => (
            <div
              key={b.id}
              data-ticket-block={b.id}
              data-size={b.size ? "custom" : undefined}
              data-weight={b.bold == null ? undefined : String(b.bold)}
              style={{
                textAlign: b.align,
                fontSize: b.size,
                whiteSpace: ["text", "pair", "coupon", "signature"].includes(b.kind) ? "pre-line" : undefined,
                overflowWrap: "anywhere",
                fontWeight: b.bold == null ? undefined : b.bold ? 800 : 400,
                paddingBlock: b.kind !== "space" && b.gap ? `${b.gap}mm` : undefined,
                border:
                  b.kind !== "divider" && b.border && b.border !== "none" ? `1px ${b.border} currentColor` : undefined,
              }}
            >
              {content(b)}
            </div>
          ))}
      </div>
      <style>{`.ticket, .ticket * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .ticket [data-size="custom"] * {font-size:inherit}
      .ticket [data-weight="true"] * {font-weight:800}
      .ticket [data-weight="false"] * {font-weight:400}
      @media print {
        body.ticket-printing > *:not(.ticket-print-scope) { display: none !important; }
        body.ticket-printing { background: #fff !important; margin: 0 !important; }
        body.ticket-printing .ticket-print-scope { position: static !important; background: #fff !important; padding: 0 !important; margin: 0 !important; overflow: visible !important; height: auto !important; max-height: none !important; }
        body.ticket-printing .no-print { display: none !important; }
        .ticket { width: ${width}mm !important; }
      } @page { size: ${width}mm auto; margin: 0; }`}</style>
    </div>
  );
}

/// Ruled divider with a centre diamond (prints crisp on thermal paper).
function Ornament() {
  return (
    <div className="my-1.5 flex items-center gap-1.5" aria-hidden>
      <span className="h-[2px] flex-1 bg-black" />
      <span className="text-[10px] leading-none">◆</span>
      <span className="h-[2px] flex-1 bg-black" />
    </div>
  );
}
