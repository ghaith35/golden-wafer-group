import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getOrCreateSettings } from "@/lib/settings/helpers";
import { readEditableLibrary } from "@/lib/tickets/design";
import { listTicketImages } from "@/lib/tickets/images";
import { prisma } from "@/lib/db";
import { TicketDesigner } from "@/components/tickets/TicketDesigner";

export default async function TicketSettings({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const session = await getSession();
  if (!session || session.role !== "Admin") redirect(`/${locale}/settings/sales`);
  const [settings, company] = await Promise.all([
    getOrCreateSettings(session.companyId),
    prisma.company.findUniqueOrThrow({
      where: { id: session.companyId },
      select: { name: true, address: true, phone: true, rc: true, nif: true, nis: true },
    }),
  ]);
  return (
    <TicketDesigner
      initial={readEditableLibrary(settings.ticketDraft ?? settings.ticketPublished)}
      initialImages={await listTicketImages(session.companyId, settings)}
      revision={settings.ticketRevision}
      previewDate={new Date().toISOString()}
      language={settings.ticketLang === "ar" ? "ar" : "fr"}
      company={{ ...company, ticketLogo: settings.ticketLogo }}
    />
  );
}
