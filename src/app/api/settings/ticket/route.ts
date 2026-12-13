import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getOrCreateSettings, requireAdmin } from "@/lib/settings/helpers";
import { editableLibrarySchema, readEditableLibrary } from "@/lib/tickets/design";
import { listTicketImages } from "@/lib/tickets/images";

const changes = z.object({ revision: z.number().int().nonnegative(), publish: z.boolean(), library: editableLibrarySchema });
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const settings = await getOrCreateSettings(auth.session.companyId);
  return NextResponse.json({
    library: readEditableLibrary(settings.ticketDraft ?? settings.ticketPublished),
    images: await listTicketImages(auth.session.companyId, settings),
    revision: settings.ticketRevision,
    logo: settings.ticketLogo,
    language: settings.ticketLang,
  });
}
export async function PUT(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const parsed = changes.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_design" }, { status: 400 });
  const { revision, publish, library } = parsed.data;
  if (publish && library.designs.some((d) => !d.blocks.some((b) => !b.hidden)))
    return NextResponse.json({ error: "empty_design" }, { status: 400 });
  const encoded = JSON.stringify({ ...library, edition: publish ? revision + 1 : undefined });
  if (encoded.length > 200000) return NextResponse.json({ error: "too_large" }, { status: 413 });
  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.companySettings.updateMany({
      where: { companyId: auth.session.companyId, ticketRevision: revision },
      data: {
        ticketDraft: encoded,
        ...(publish ? { ticketPublished: encoded, ticketLang: library.language } : {}),
        ticketRevision: { increment: 1 },
      },
    });
    if (publish && result.count)
      await tx.ticketPublication.create({
        data: { companyId: auth.session.companyId, revision: revision + 1, library: encoded },
      });
    return result;
  });
  if (!updated.count) return NextResponse.json({ error: "design_changed" }, { status: 409 });
  return NextResponse.json({ revision: revision + 1 });
}
