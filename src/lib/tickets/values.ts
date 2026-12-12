import type { TicketVM, TicketCompanyVM, TicketLineVM } from "@/components/sales/TicketView";
import { dz, dzMoney, fmtDT } from "@/lib/format";
import type { Field } from "./design";

export function ticketUnits(product?: { conversions?: { factor?: unknown }[] } | null) {
  const factors = product?.conversions?.map((c) => Number(c.factor)).filter((f) => f > 0) ?? [];
  const pieceFactor = Math.min(1, ...factors);
  const cartonFactor = factors.filter((f) => f > 1).sort((a, b) => a - b)[0] ?? (pieceFactor < 1 ? 1 : undefined);
  return { pieceFactor, cartonFactor };
}
export function quantities(line: TicketLineVM) {
  const qty = Number(line.qty);
  const base = Number(line.baseQty ?? qty);
  const unit = qty > 0 ? base / qty : 1;
  const carton = line.cartonFactor ?? (unit > 1 ? unit : undefined);
  const piece = line.pieceFactor ?? 1;
  const cartons = carton ? Math.floor(base / carton + 1e-8) : 0;
  const pieces = base / piece;
  const loose = Math.round(((base - cartons * (carton ?? 0)) / piece) * 1000) / 1000;
  return {
    cartons,
    pieces,
    loose,
    perCarton: carton ? carton / piece : undefined,
    cartonPrice: carton && unit ? (Number(line.unitPrice) * carton) / unit : undefined,
    piecePrice: pieces ? Number(line.lineTotal) / pieces : 0,
  };
}
export function creditBalanceLabel(lang: string, field: "oldDebt" | "newDebt") {
  if (lang === "ar") return field === "oldDebt" ? "رصيد دائن سابق" : "رصيد دائن جديد";
  if (lang === "fr") return field === "oldDebt" ? "Avoir précédent" : "Nouvel avoir";
  return field === "oldDebt" ? "Previous customer credit" : "New customer credit";
}
export function receiptValues(t: TicketVM, c: TicketCompanyVM, lang: string): Record<Field, string> {
  const quantitiesByLine = t.lines.map(quantities);
  return {
    company: c.name,
    address: c.address ?? "",
    phone: c.phone ?? "",
    rc: c.rc ?? "",
    nif: c.nif ?? "",
    nis: c.nis ?? "",
    number: t.number,
    date: fmtDT(t.date, lang),
    van: t.location?.name ?? "",
    driver: t.seller ?? "",
    driverPhone: t.sellerPhone ?? "",
    client: t.client?.name ?? "",
    clientCode: t.client?.code ?? "",
    clientPhone: t.client?.phone ?? "",
    tier: t.client?.tierName ?? "",
    total: dzMoney(Number(t.total), 2),
    paid: dzMoney(Number(t.paid), 2),
    due: dzMoney(Number(t.total) - Number(t.paid), 2),
    oldDebt: t.oldDebt == null ? "" : dzMoney(Number(t.oldDebt), 2),
    newDebt: t.newDebt == null ? "" : dzMoney(Number(t.newDebt), 2),
    discount: Number(t.remise) ? dzMoney(Number(t.remise), 2) : "",
    cartons: dz(quantitiesByLine.reduce((s, l) => s + l.cartons, 0)),
    pieces: dz(quantitiesByLine.reduce((s, l) => s + l.loose, 0)),
    items: dz(t.lines.length),
  };
}
export function fillText(text: string, values: Record<Field, string>) {
  return text.replace(/\{(\w+)\}/g, (token, key) => (Object.hasOwn(values, key) ? values[key as Field] : token));
}
