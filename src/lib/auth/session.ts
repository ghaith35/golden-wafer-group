import { cookies } from "next/headers";
import { verifyToken, toStaffClaims, ACCESS_MAX_AGE, REFRESH_MAX_AGE, type SessionPayload } from "./tokens";
import { postExpiredTicketDebt } from "@/lib/sales/same-day-payment";
import { prisma } from "@/lib/db";

export { ACCESS_MAX_AGE, REFRESH_MAX_AGE };
export type { SessionPayload };
export { signAccessToken, signRefreshToken } from "./tokens";

export async function getSession(): Promise<(SessionPayload & { userId: string }) | null> {
  const store = await cookies();
  const access = store.get("access_token")?.value;
  const refresh = store.get("refresh_token")?.value;
  if (!access && !refresh) return null;
  try {
    // Never die: if the access cookie is missing/expired, the long-lived
    // refresh cookie keeps THIS request authenticated (the proxy re-mints the
    // access cookie for the next one). Only logout / cleared cookies end a session.
    let payload: SessionPayload | null = null;
    if (access) payload = toStaffClaims(await verifyToken(access).catch(() => null), "access");
    if (!payload && refresh) payload = toStaffClaims(await verifyToken(refresh).catch(() => null), "refresh");
    if (!payload) return null;
    const companyId = payload.companyId;
    // Deep fix: a token can outlive its company (DB reset, company deleted).
    // Without this check every company-scoped query 500s on FK violations;
    // returning null degrades to a clean login redirect instead.
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } });
    if (!company) return null;
    await postExpiredTicketDebt(companyId);
    return {
      userId: payload.sub,
      companyId,
      username: payload.username,
      role: payload.role,
      sub: payload.sub,
    };
  } catch {
    return null;
  }
}

export function cookieSecure(): boolean {
  if (process.env.COOKIE_SECURE != null) return process.env.COOKIE_SECURE === "true";
  return process.env.NODE_ENV === "production";
}
