import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  blockVisible,
  defaultDesign,
  defaultLibrary,
  editableLibrarySchema,
  imageAsset,
  librarySchema,
  readEditableLibrary,
  readLibrary,
  selectDesign,
  type Design,
} from "@/lib/tickets/design";
import { quantities, ticketUnits } from "@/lib/tickets/values";
import { TicketView } from "@/components/sales/TicketView";
import { sampleLabels, sampleTicket } from "@/components/tickets/sample";

describe("80 mm ticket designs", () => {
  it("restores an independent original layout and recovers old snapshots", () => {
    const changed = defaultDesign();
    changed.blocks.reverse();
    expect(readLibrary("invalid").designs[0]).toEqual(defaultDesign());
    expect(defaultDesign().blocks[0].kind).toBe("logo");
    expect(defaultDesign().blocks.at(-1)?.kind).toBe("space");
  });
  it("restores a deleted built-in design in the editor without changing older publications", () => {
    const designs = Array.from({ length: 16 }, (_, index) => ({
      ...defaultDesign(), id: `custom-${index}`, name: `Custom ${index}`,
    }));
    const legacy = { ...defaultLibrary(), designs, assignments: { default: designs[0].id } };
    const raw = JSON.stringify(legacy);
    expect(editableLibrarySchema.safeParse(legacy).success).toBe(false);
    const editable = readEditableLibrary(raw);
    expect(editable.designs).toEqual([defaultDesign(), ...designs]);
    expect(editable.assignments).toEqual(legacy.assignments);
    expect(editableLibrarySchema.safeParse(editable).success).toBe(true);
    expect(readLibrary(raw)).toEqual(legacy);
  });
  it("prefers credit, then channel, then the company default", () => {
    const lib = defaultLibrary();
    for (const id of ["credit", "van", "pos"]) lib.designs.push({ ...defaultDesign(), id });
    lib.assignments = { default: "original", credit: "credit", pos: "pos", van: "van" };
    expect(selectDesign(lib, "VAN", 50).id).toBe("credit");
    expect(selectDesign(lib, "VAN", 0).id).toBe("van");
    expect(selectDesign(lib, "POS", 0).id).toBe("pos");
    expect(selectDesign(lib, "DEPOT", 0).id).toBe("original");
    expect(librarySchema.safeParse({ ...lib, assignments: { default: "missing" } }).success).toBe(false);
  });
  it("evaluates coupons on the Algerian sale date and handles mixed units including legacy carton bases", () => {
    const sample = { ...sampleTicket("cash", "POS", "2026-12-05T12:00:00Z"), date: "2026-12-05T23:05:00Z" };
    expect(blockVisible({ id: "p", kind: "coupon", start: "2026-12-06", when: "pos" }, sample)).toBe(true);
    expect(blockVisible({ id: "p", kind: "coupon", end: "2026-12-05" }, sample)).toBe(false);
    expect(blockVisible({ id: "p", kind: "credit", when: "credit" }, sample)).toBe(false);
    expect(quantities(sample.lines[1])).toMatchObject({ cartons: 1, loose: 3, pieces: 15 });
    const units = ticketUnits({ conversions: [{ factor: 0.125 }] });
    expect(quantities({ ...sample.lines[0], qty: 11, baseQty: 1.375, ...units })).toMatchObject({
      cartons: 1,
      loose: 3,
      pieces: 11,
    });
  });
  it.each([undefined, "compact"] as const)("toggles DA on item prices for table style %s", (tableStyle) => {
    const design: Design = {
      id: "currency",
      name: "Currency",
      blocks: [{ id: "items", kind: "table", tableStyle }],
    };
    const render = (showItemCurrency?: boolean) =>
      renderToStaticMarkup(createElement(TicketView, {
        ticket: {
          ...sampleTicket("cash", "VAN", "2026-12-05T12:00:00Z"),
          receiptDesign: JSON.stringify({ ...design, showItemCurrency }),
        },
        company: { name: "GW" },
        lang: "fr",
        locale: "fr",
        width: "80",
        labels: sampleLabels("fr"),
      }));

    expect(render()).not.toContain(" DA");
    expect(render(false)).not.toContain(" DA");
    expect(render(true)).toContain(" DA");
  });
  it("renders the issued design after another is published, preserving escaped text and receipt language", () => {
    const design: Design = {
      id: "saved",
      name: "Saved",
      language: "fr",
      blocks: [{ id: "g", kind: "text", text: { fr: "Merci {client}", ar: "عربي" } }],
    };
    const ticket = {
      ...sampleTicket("credit", "VAN", "2026-12-05T12:00:00Z"),
      receiptDesign: JSON.stringify(design),
      client: { name: "<test>" },
    };
    const html = renderToStaticMarkup(
      createElement(TicketView, {
        ticket,
        company: { name: "GW", ticketPublished: JSON.stringify(defaultLibrary()) },
        lang: "ar",
        locale: "ar",
        width: "80",
        labels: sampleLabels("ar"),
      }),
    );
    expect(html).toContain("Merci &lt;test&gt;");
    expect(html).toContain('dir="ltr"');
    expect(html).not.toContain("L KIDS H");
    expect(imageAsset("https://example.com/tracker")).toBeNull();
  });
});
