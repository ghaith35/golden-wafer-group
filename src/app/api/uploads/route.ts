import { NextResponse } from "next/server";
import { writeFile, mkdir, unlink } from "node:fs/promises";
import { join, extname } from "node:path";
import { randomBytes } from "node:crypto";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { uploadsRoot } from "@/lib/uploads/store";

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
]);

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "missing_file" }, { status: 400 });
  if (!ALLOWED.has(file.type)) return NextResponse.json({ error: "bad_type" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 400 });

  // Optional subfolder (products | vans | invoices). Defaults to products for compat.
  const dirName = form?.get("dir");
  if (dirName === "tickets" && session.role !== "Admin") return NextResponse.json({error:"forbidden"}, {status:403});
  const sub = dirName === "tickets" ? "tickets" : dirName === "vans" ? "vans" : dirName === "invoices" ? "invoices" : "products";

  const ext = ALLOWED.get(file.type) ?? extname(file.name);
  const name = `${randomBytes(12).toString("hex")}${ext}`;
  // Persistent app-data storage (see src/lib/uploads/store.ts): bundle
  // public/ dirs are wiped from view on every update — uploads must not live
  // there or product images break after the next update.
  const dir = join(uploadsRoot(), sub);
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, Buffer.from(await file.arrayBuffer()));
  const url = `/uploads/${sub}/${name}`;
  if (sub !== "tickets") return NextResponse.json({ url }, { status: 201 });

  try {
    const image = await prisma.ticketImage.create({
      data: { companyId: session.companyId, url, name: file.name.trim().slice(0, 150) || null },
      select: { url: true, name: true },
    });
    return NextResponse.json(image, { status: 201 });
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  }
}
