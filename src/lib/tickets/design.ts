import { z } from "zod";
import { TICKET_LOGOS, ticketLogoAsset } from "@/lib/brand/ticket-logos";

export const blockKinds = [
  "logo",
  "header",
  "meta",
  "client",
  "table",
  "packs",
  "totals",
  "ticketQr",
  "footer",
  "text",
  "image",
  "summary",
  "credit",
  "qr",
  "coupon",
  "signature",
  "divider",
  "space",
  "pair",
] as const;
export const conditions = ["always", "pos", "van", "credit", "paid", "discount", "client"] as const;
export const columns = ["name", "piecePrice", "qty", "price", "total", "reference", "cartonPrice"] as const;
export const fields = [
  "company",
  "address",
  "phone",
  "rc",
  "nif",
  "nis",
  "number",
  "date",
  "van",
  "driver",
  "driverPhone",
  "client",
  "clientCode",
  "clientPhone",
  "tier",
  "total",
  "paid",
  "due",
  "oldDebt",
  "newDebt",
  "discount",
  "cartons",
  "pieces",
  "items",
] as const;
const id = z.string().min(1).max(80);
const text = z.string().max(500);
const localized = z.object({ ar: text, fr: text });
const upload = z.string().regex(/^\/uploads\/tickets\/[a-f0-9]{24}\.(jpg|png|webp)$/);
const unique = (values: string[]) => new Set(values).size === values.length;

export const blockSchema = z
  .object({
    id,
    kind: z.enum(blockKinds),
    when: z.enum(conditions).optional(),
    hidden: z.boolean().optional(),
    align: z.enum(["left", "center", "right"]).optional(),
    size: z.number().int().min(8).max(26).optional(),
    hideZeroDebt: z.boolean().optional(),
    bold: z.boolean().optional(),
    border: z.enum(["none", "solid", "dashed", "double"]).optional(),
    gap: z.number().int().min(0).max(25).optional(),
    width: z.number().int().min(15).max(100).optional(),
    text: localized.optional(),
    second: localized.optional(),
    asset: z.union([z.enum(TICKET_LOGOS), upload]).optional(),
    target: z.string().max(300).optional(),
    code: z.string().max(64).optional(),
    start: z.iso.date().optional(),
    end: z.iso.date().optional(),
    fields: z.array(z.enum(fields)).max(fields.length).refine(unique).optional(),
    columns: z.array(z.enum(columns)).min(1).max(columns.length).refine(unique).optional(),
    labels: z.partialRecord(z.enum([...fields, ...columns]), localized).optional(),
    tableStyle: z.enum(["classic", "ruled", "compact", "stacked"]).optional(),
    quantity: z.enum(["sold", "mixed", "pieces"]).optional(),
    details: z
      .array(z.enum(["reference", "pack", "gift", "discount", "piecePrice"]))
      .max(5)
      .refine(unique)
      .optional(),
  })
  .refine((b) => !b.start || !b.end || b.start <= b.end);
export type Block = z.infer<typeof blockSchema>;
export type Kind = Block["kind"];
export type Column = (typeof columns)[number];
export type Field = (typeof fields)[number];
export const designSchema = z.object({
  id,
  showItemCurrency: z.boolean().optional(),
  language: z.enum(["ar", "fr"]).optional(),
  name: z.string().trim().min(1).max(60),
  blocks: z
    .array(blockSchema)
    .max(50)
    .refine((bs) => unique(bs.map((b) => b.id))),
});
export type Design = z.infer<typeof designSchema>;
export const slots = ["default", "pos", "van", "credit"] as const;
export const ORIGINAL_TICKET_DESIGN_ID = "original";
// Existing libraries can already have 16 designs after deleting the original.
export const MAX_TICKET_DESIGNS = 17;
export const librarySchema = z
  .object({
    version: z.literal(1),
    edition: z.number().int().nonnegative().optional(),
    language: z.enum(["ar", "fr"]).optional(),
    designs: z.array(designSchema).min(1).max(MAX_TICKET_DESIGNS),
    assignments: z.object({ default: id, pos: id.optional(), van: id.optional(), credit: id.optional() }),
  })
  .refine(
    (lib) =>
      unique(lib.designs.map((d) => d.id)) &&
      Object.values(lib.assignments).every((v) => lib.designs.some((d) => d.id === v)),
  );
export type Library = z.infer<typeof librarySchema>;
export const editableLibrarySchema = librarySchema.refine(
  (library) => library.designs.some((design) => design.id === ORIGINAL_TICKET_DESIGN_ID),
);
const original: Kind[] = [
  "logo",
  "header",
  "divider",
  "meta",
  "client",
  "divider",
  "table",
  "packs",
  "totals",
  "divider",
  "ticketQr",
  "footer",
  "space",
];
export function defaultDesign(): Design {
  return { id: ORIGINAL_TICKET_DESIGN_ID, name: "Golden Wafer", blocks: original.map((kind, i) => ({ id: kind + i, kind })) };
}
export function defaultLibrary(): Library {
  return { version: 1, designs: [defaultDesign()], assignments: { default: ORIGINAL_TICKET_DESIGN_ID } };
}
export function readLibrary(raw: string | null | undefined): Library {
  if (raw)
    try {
      const parsed = librarySchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      /* Old or incomplete device snapshot. */
    }
  return defaultLibrary();
}
export function readEditableLibrary(raw: string | null | undefined): Library {
  const library = readLibrary(raw);
  if (library.designs.some((design) => design.id === ORIGINAL_TICKET_DESIGN_ID)) return library;
  return { ...library, designs: [defaultDesign(), ...library.designs] };
}
export function selectDesign(lib: Library, channel: string | undefined, due: number) {
  const route = channel === "POS" ? "pos" : channel === "VAN" ? "van" : "default";
  const id = (due > 0 && lib.assignments.credit) || lib.assignments[route] || lib.assignments.default;
  return lib.designs.find((d) => d.id === id)!;
}
/** Freeze inherited settings alongside the selected blocks at the moment of sale. */
export function issuedReceipt(
  lib: Library,
  channel: string,
  due: number,
  logo: string | null | undefined,
  language: string,
) {
  const design = selectDesign(lib, channel, due);
  const preset = TICKET_LOGOS.find((id) => id === logo) ?? "default";
  return JSON.stringify({
    ...design,
    language: lib.language ?? (language === "ar" ? "ar" : "fr"),
    blocks: design.blocks.map((b) =>
      (b.kind === "logo" || b.kind === "image") && !b.asset ? { ...b, asset: preset } : b,
    ),
  });
}
export function blockVisible(
  b: Block,
  ticket: { total: unknown; paid: unknown; remise?: unknown; channel?: string; client?: unknown; date: string | Date },
) {
  if (b.hidden) return false;
  if (b.start || b.end) {
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Algiers",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ticket.date));
    if ((b.start && day < b.start) || (b.end && day > b.end)) return false;
  }
  const due = Number(ticket.total) - Number(ticket.paid);
  switch (b.when) {
    case "credit":
      return due > 0;
    case "paid":
      return due <= 0;
    case "pos":
      return ticket.channel === "POS";
    case "van":
      return ticket.channel === "VAN";
    case "client":
      return !!ticket.client;
    case "discount":
      return Number(ticket.remise) > 0;
    default:
      return true;
  }
}
export function imageAsset(asset?: string | null) {
  if (isUploadedTicketImage(asset)) return asset;
  return ticketLogoAsset(asset);
}
export function isUploadedTicketImage(asset: unknown): asset is string {
  return upload.safeParse(asset).success;
}
