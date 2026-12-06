import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { confirmOrderGroup, previewOrderGroup, previewOrderGroupLoad } from "@/lib/sales/order-groups";

const saleId = z.string().min(1).max(128);
const versionsSchema = z.record(saleId, z.iso.datetime()).refine((versions) => {
  const count = Object.keys(versions).length;
  return count > 0 && count <= 300;
});
const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), ids: z.array(saleId).min(1).max(300) }),
  z.object({ action: z.literal("load-preview"), vanId: saleId, versions: versionsSchema }),
  z.object({
    action: z.literal("confirm"),
    id: z.uuid(),
    vanId: saleId.optional(),
    versions: versionsSchema,
    fromVan: z.record(saleId, z.number().finite().nonnegative()).optional(),
  }),
]);

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role === "Livreur") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const cursor = new URL(req.url).searchParams.get("before");
  if (cursor && !z.uuid().safeParse(cursor).success) return NextResponse.json({ error: "validation_error" }, { status: 400 });
  if (cursor && !await prisma.orderConfirmationGroup.findFirst({ where: { id: cursor, companyId: session.companyId }, select: { id: true } })) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const groups = await prisma.orderConfirmationGroup.findMany({
    where: { companyId: session.companyId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: 21,
    select: { id: true, createdAt: true, summary: true },
  });
  return NextResponse.json({ groups: groups.slice(0, 20), next: groups.length > 20 ? groups[19].id : null });
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role === "Livreur") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "validation_error" }, { status: 400 });

  try {
    const data = parsed.data;
    if (data.action === "preview") {
      return NextResponse.json({ id: randomUUID(), summary: await previewOrderGroup(session.companyId, [...new Set(data.ids)]) });
    }
    if (data.action === "load-preview") {
      return NextResponse.json(await previewOrderGroupLoad(session.companyId, data.versions, data.vanId));
    }
    return NextResponse.json(await confirmOrderGroup(session.companyId, session.userId, data.id, data.versions, data.vanId, data.fromVan));
  } catch (error) {
    const err = error as Error & { status?: number; short?: unknown };
    if (!err.status || err.status >= 500) console.error("Order group request failed", error);
    return NextResponse.json({ error: err.status ? err.message : "group_error", short: err.short }, { status: err.status ?? 500 });
  }
}
