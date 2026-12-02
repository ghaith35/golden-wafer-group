import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { getLivreurVan } from "@/app/[locale]/(app)/livreur/_data";
import { createNoSaleVisit } from "@/lib/closed-visits/service";
import { requestOperationId } from "@/lib/sync/validation";

const bodySchema = z.object({
  clientId: z.string().min(1),
  reason: z.string().min(1).max(100).nullable().optional(),
  note: z.string().trim().max(500).optional(),
  startedAt: z.number(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const van = await getLivreurVan(session.companyId, session.userId);
  if (!van) return NextResponse.json({ error: "bad_van" }, { status: 403 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  const opId = requestOperationId(req);
  if (!parsed.success || !opId) return NextResponse.json({ error: "validation_error" }, { status: 400 });

  try {
    const id = await createNoSaleVisit({
      ...parsed.data, opId, companyId: session.companyId, userId: session.userId,
      vanId: van.id, occurredAt: new Date(),
    });
    return NextResponse.json({ id });
  } catch (error) {
    const failure = error as Error & { status?: number };
    if (failure.status) return NextResponse.json({ error: failure.message }, { status: failure.status });
    throw error;
  }
}
