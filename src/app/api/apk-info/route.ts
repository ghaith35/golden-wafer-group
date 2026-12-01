import { NextResponse } from "next/server";
import { getApkMeta, getWebBuildId } from "@/lib/update-feed";

export const dynamic = "force-dynamic";

/// Public update feed for the van phones (works before login):
/// web build id + latest APK (versionCode, name, size, download URL).
export async function GET(request: Request) {
  try {
    const [buildId, apk] = await Promise.all([getWebBuildId(), getApkMeta(new URL(request.url).searchParams.get("appId"))]);
    return NextResponse.json({ web: { buildId }, apk });
  } catch {
    return NextResponse.json({ web: { buildId: "" }, apk: null });
  }
}
