import { Truck } from "lucide-react";
import { BackButton } from "@/components/ui/BackButton";
import { PrintButton } from "@/components/ui/PrintButton";
import { OrderCartonQuantity } from "@/components/sales/OrderCartonQuantity";

const copy = {
  ar: { title: "سند تحميل من المستودع", print: "طباعة / حفظ PDF", vehicle: "الشاحنة المستلمة", batch: "المجموعة", order: "الطلب", date: "تاريخ التحميل", product: "المنتج", reference: "المرجع", quantity: "الكمية من المستودع", warehouse: "أمين المستودع", driver: "السائق المستلم" },
  fr: { title: "Bon de chargement dépôt", print: "Imprimer / PDF", vehicle: "Camion destinataire", batch: "Lot", order: "Commande", date: "Date de chargement", product: "Produit", reference: "Référence", quantity: "Quantité du dépôt", warehouse: "Magasinier", driver: "Chauffeur réceptionnaire" },
  en: { title: "Depot loading sheet", print: "Print / Save PDF", vehicle: "Receiving van", batch: "Batch", order: "Order", date: "Loading date", product: "Product", reference: "Reference", quantity: "Quantity from depot", warehouse: "Storekeeper", driver: "Receiving driver" },
} as const;

export function DepotLoadSheet({ locale, companyName, vanName, rows, label, reference, createdAt, backHref }: {
  locale: string;
  companyName: string;
  vanName: string;
  rows: { productId: string; name: string; reference: string | null; quantity: number; unit?: string | null; pack?: { name: string; factor: number } }[];
  label: "batch" | "order";
  reference: string;
  createdAt: Date;
  backHref: string;
}) {
  const text = copy[locale === "ar" || locale === "en" ? locale : "fr"];
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Algiers" }).format(createdAt);

  return (
    <div className="depot-print min-h-screen bg-neutral-200 p-3 sm:p-5 print:min-h-0 print:bg-white print:p-0">
      <div className="mx-auto mb-3 flex max-w-[210mm] justify-between gap-3 print:hidden">
        <BackButton fallback={backHref} />
        <PrintButton label={text.print} className="min-h-11 rounded-xl bg-[#c9951a] px-4 text-sm font-black text-[#181105]" />
      </div>
      <article className="mx-auto max-w-[210mm] overflow-hidden bg-white text-[#231b10] shadow-xl print:max-w-none print:overflow-visible print:shadow-none">
        <header className="depot-keep border-b-4 border-[#c9951a] bg-[#251c0e] p-5 text-white sm:p-8">
          <div className="mb-4 flex items-center justify-between gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/logo-192.png" alt="" className="size-12 shrink-0 rounded-lg bg-white object-contain p-1" />
            <p className="min-w-0 flex-1 text-sm font-bold text-[#f4d694]">{companyName}</p>
            <span className="shrink-0 rounded-md border border-[#c9951a] px-2 py-1 text-xs font-bold">{text[label]} · <bdi>{reference}</bdi></span>
          </div>
          <h1 className="text-2xl font-black sm:text-3xl">{text.title}</h1>
        </header>
        <div className="space-y-5 p-4 sm:p-7 print:p-4">
          <dl className="depot-keep grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-[#e5d4aa] bg-[#fcf7e9] p-3">
              <dt className="flex items-center gap-1.5 text-xs font-bold text-[#66532b]"><Truck size={15} aria-hidden="true" />{text.vehicle}</dt>
              <dd className="mt-1 break-words text-base font-black"><bdi>{vanName}</bdi></dd>
            </div>
            <div className="rounded-xl border border-[#e5d4aa] bg-[#fcf7e9] p-3">
              <dt className="text-xs font-bold text-[#66532b]">{text.date}</dt>
              <dd className="mt-1 text-sm font-black"><bdi>{date}</bdi></dd>
            </div>
          </dl>

          <table className="depot-table w-full table-fixed border-collapse border border-[#ded5c3] text-xs sm:text-sm">
            <colgroup><col /><col className="w-[22%]" /><col className="w-[29%]" /></colgroup>
            <thead className="bg-[#f4e8c9]">
              <tr>
                <th scope="col" className="p-2 text-start">{text.product}</th>
                <th scope="col" className="p-2 text-start">{text.reference}</th>
                <th scope="col" className="p-2 text-end">{text.quantity}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.productId} className="border-t border-[#e9e1d1] even:bg-[#faf7ef]">
                  <th scope="row" className="break-words p-2 text-start font-bold"><bdi>{row.name}</bdi></th>
                  <td className="break-words p-2 text-[#66532b]"><bdi>{row.reference ?? "—"}</bdi></td>
                  <td className="p-2 text-end font-black tabular-nums">
                    <OrderCartonQuantity quantity={row.quantity} unit={row.unit} pack={row.pack} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <footer className="depot-keep grid grid-cols-2 gap-2">
            {[text.warehouse, text.driver].map((role) => (
              <div key={role} className="min-h-20 rounded-lg border border-[#ded5c3] p-3 text-xs font-bold">{role}</div>
            ))}
          </footer>
        </div>
      </article>
      <style>{`
        @page { size: A4; margin: 10mm; }
        .depot-print { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
        .depot-table thead { display: table-header-group; }
        .depot-keep, .depot-table tr { break-inside: avoid; }
        @media print {
          body { background: #fff !important; }
          [data-shell-content], [data-shell-content] main { padding: 0 !important; }
          .gw-watermark { display: none !important; }
        }
      `}</style>
    </div>
  );
}
