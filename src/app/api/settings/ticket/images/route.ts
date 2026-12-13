import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/settings/helpers";
import { isUploadedTicketImage } from "@/lib/tickets/design";
import { removeTicketImage } from "@/lib/tickets/images";

export async function DELETE(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const url = body?.url;
  if (!isUploadedTicketImage(url)) return NextResponse.json({ error: "bad_image" }, { status: 400 });
  const removed = await removeTicketImage(auth.session.companyId, url);
  if (!removed) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
