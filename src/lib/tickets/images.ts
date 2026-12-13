import { prisma } from "@/lib/db";
import { isUploadedTicketImage, readLibrary } from "./design";

type SavedDesigns = { ticketDraft: string | null; ticketPublished: string | null };

function existingImageUrls(settings: SavedDesigns | null) {
  return new Set(
    [settings?.ticketDraft, settings?.ticketPublished].flatMap((raw) =>
      readLibrary(raw).designs.flatMap((design) =>
        design.blocks.map((block) => block.asset).filter(isUploadedTicketImage),
      ),
    ),
  );
}

export async function listTicketImages(companyId: string, settings: SavedDesigns) {
  const rows = await prisma.ticketImage.findMany({
    where: { companyId },
    orderBy: [{ createdAt: "desc" }, { url: "asc" }],
    select: { url: true, name: true, removedAt: true },
  });
  const legacy = existingImageUrls(settings);
  for (const row of rows) legacy.delete(row.url);
  return [
    ...rows.flatMap(({ url, name, removedAt }) => removedAt ? [] : [{ url, name }]),
    ...Array.from(legacy, (url) => ({ url, name: null })),
  ];
}

export async function removeTicketImage(companyId: string, url: string) {
  const where = { companyId_url: { companyId, url } };
  const image = await prisma.ticketImage.findUnique({ where, select: { removedAt: true } });
  if (image?.removedAt) return true;
  if (!image) {
    const settings = await prisma.companySettings.findUnique({
      where: { companyId }, select: { ticketDraft: true, ticketPublished: true },
    });
    if (!existingImageUrls(settings).has(url)) return false;
  }

  // Published receipts keep using their original URL after an image leaves the gallery.
  const removedAt = new Date();
  await prisma.ticketImage.upsert({
    where,
    create: { companyId, url, removedAt },
    update: { removedAt },
  });
  return true;
}
