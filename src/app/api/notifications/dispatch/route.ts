import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { dispatchAdminPush } from "@/lib/notifications/push-worker";

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function POST(request: Request) {
  const secret = process.env.FCM_DISPATCH_SECRET;
  const project = process.env.FCM_PROJECT_ID;
  if (!secret || (!project && !process.env.WEB_PUSH_PUBLIC_KEY)) return NextResponse.json({ error: "push_unavailable" }, { status: 503 });
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const result = await dispatchAdminPush(project);
    return NextResponse.json(result, { status: result.failed ? 502 : 200 });
  } catch {
    return NextResponse.json({ error: "push_unavailable" }, { status: 503 });
  }
}
