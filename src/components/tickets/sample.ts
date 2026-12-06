import type { TicketVM, TicketLabels } from "@/components/sales/TicketView";
import { thermalLabels } from "@/lib/tickets/labels";
export const sampleLabels = (lang: "ar" | "fr"): TicketLabels => thermalLabels[lang];
export function sampleTicket(scenario: string, channel: string, previewDate: string): TicketVM {
  const lines = [
    { name: "L KIDS H", reference: "REF-00008", qty: 2, baseQty: 48, cartonFactor: 24, unitPrice: 420, lineTotal: 840 },
    {
      name: "OGGY BRUNCH",
      reference: "REF-00017",
      qty: 15,
      baseQty: 15,
      cartonFactor: 12,
      unitPrice: 80,
      lineTotal: 1200,
    },
    {
      name: "LYNO MIX",
      reference: "REF-00012",
      qty: 1,
      baseQty: 8,
      cartonFactor: 8,
      unitPrice: 0,
      lineTotal: 0,
      bonus: true,
    },
  ];
  const all = scenario === "long" ? Array.from({ length: 18 }, (_, i) => lines[i % 3]) : lines;
  const total = all.reduce((sum, l) => sum + l.lineTotal, 0) - 40;
  return {
    number: "TEST-001",
    date: new Date(previewDate),
    channel,
    total,
    paid: scenario === "credit" ? 500 : total,
    remise: 40,
    oldDebt: scenario === "credit" ? 3200 : null,
    newDebt: scenario === "credit" ? 3200 + total - 500 : null,
    client: { name: "Supérette El Falah · سوبرات الفلاح", code: "CLT-001" },
    location: { name: channel === "POS" ? "POS" : "BOXER3 2014" },
    seller: "Mohammed",
    sellerPhone: "0550 00 00 00",
    lines: all,
  };
}
