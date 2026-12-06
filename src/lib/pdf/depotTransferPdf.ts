"use client";

import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { applyArabicFont, loadArabicFont, urlToDataUrl } from "./arabicPdf";

type DepotTransferPdf = {
  locale: string;
  number: string;
  orderNumber?: string;
  depot: string;
  van: string;
  date: string;
  labels: { title: string; product: string; reference: string; quantity: string; depot: string; van: string };
  rows: { product: string; reference: string; quantity: string }[];
};

export async function buildDepotTransferPdf({ locale, number, orderNumber, depot, van, date, labels, rows }: DepotTransferPdf) {
  const doc = new jsPDF({ format: "a4", unit: "mm" });
  const rtl = locale === "ar";
  const fontPack = await loadArabicFont();
  if (rtl && !fontPack) throw new Error("font");
  const font = applyArabicFont(doc, fontPack);
  const align = rtl ? "right" : "left";
  const start = rtl ? 195 : 15;

  doc.setProperties({ title: `Depot loading sheet ${number}` });
  doc.setFillColor(37, 28, 14);
  doc.roundedRect(12, 12, 186, 31, 2, 2, "F");
  const logo = await urlToDataUrl("/icons/logo-192.png");
  if (logo) doc.addImage(logo.data, logo.format, rtl ? 17 : 175, 17, 17, 17);
  doc.setTextColor(251, 231, 181);
  doc.setFont(font, "bold");
  doc.setFontSize(19);
  doc.text(labels.title, rtl ? 192 : 18, 25, { align });
  doc.setFontSize(11);
  doc.text(orderNumber ? `${orderNumber} · ${number}` : number, rtl ? 192 : 18, 34, { align });
  doc.setTextColor(45, 35, 20);
  doc.text(`${labels.depot} · ${depot}`, start, 52, { align, maxWidth: 180 });
  doc.text(`${labels.van} · ${van}`, start, 59, { align, maxWidth: 180 });
  doc.setFont(font, "normal");
  doc.text(date, start, 66, { align });

  const columns = [labels.product, labels.reference, labels.quantity];
  const ordered = (cells: string[]) => rtl ? cells.reverse() : cells;
  autoTable(doc, {
    startY: 73,
    head: [ordered(columns)],
    body: rows.map((row) => ordered([row.product, row.reference, row.quantity])),
    margin: { left: 12, right: 12, top: 15, bottom: 15 },
    styles: { font, fontSize: 11, halign: align, overflow: "linebreak", cellPadding: 3 },
    headStyles: { fillColor: [241, 226, 189], textColor: [68, 45, 12], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [250, 247, 240] },
    rowPageBreak: "avoid",
    didDrawPage: ({ pageNumber }) => {
      doc.setFont(font, "normal");
      doc.setFontSize(9);
      doc.setTextColor(95, 77, 44);
      doc.text(`${number} · ${pageNumber}`, 105, 287, { align: "center" });
    },
  });
  return doc.output("blob");
}
