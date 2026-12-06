import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";

// Regression: every JWT in the app (staff access/refresh, client portal,
// superadmin) is signed with the same key. A client-portal token placed in the
// `access_token` cookie used to be accepted as a staff session, which skipped
// the proxy's admin-API gate and exposed suppliers / purchases / dashboard...

process.env.JWT_SECRET = "test-secret-test-secret-test-secret-123456";
const KEY = new TextEncoder().encode(process.env.JWT_SECRET);

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined) }),
}));
vi.mock("@/lib/sales/same-day-payment", () => ({ postExpiredTicketDebt: vi.fn(async () => {}) }));
vi.mock("@/lib/db", () => ({
  prisma: { company: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === "co1" ? { id: "co1" } : null)) } },
}));

const sign = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(KEY);

const staff = { sub: "u1", companyId: "co1", username: "boss", role: "Admin" };

let getSession: typeof import("@/lib/auth/session").getSession;
let toStaffClaims: typeof import("@/lib/auth/tokens").toStaffClaims;
beforeEach(async () => {
  jar.clear();
  ({ getSession } = await import("@/lib/auth/session"));
  ({ toStaffClaims } = await import("@/lib/auth/tokens"));
});

describe("toStaffClaims", () => {
  it("accepts a plain access token and a refresh token (each as its own kind only)", () => {
    expect(toStaffClaims(staff, "access")).toEqual(staff);
    expect(toStaffClaims({ ...staff, _type: "refresh" }, "refresh")).toEqual(staff);
    expect(toStaffClaims({ ...staff, _type: "refresh" }, "access")).toBeNull();
    expect(toStaffClaims(staff, "refresh")).toBeNull();
  });
  it("rejects portal and superadmin tokens", () => {
    expect(toStaffClaims({ clientId: "c1", companyId: "co1", _type: "portal" }, "access")).toBeNull();
    expect(toStaffClaims({ adminId: "a1", username: "root", _type: "superadmin" }, "access")).toBeNull();
    // even a portal token padded with staff-looking fields
    expect(toStaffClaims({ ...staff, _type: "portal" }, "access")).toBeNull();
  });
  it("rejects missing or unknown roles and missing ids", () => {
    expect(toStaffClaims({ ...staff, role: undefined }, "access")).toBeNull();
    expect(toStaffClaims({ ...staff, role: "Owner" }, "access")).toBeNull();
    expect(toStaffClaims({ ...staff, sub: undefined }, "access")).toBeNull();
    expect(toStaffClaims({ ...staff, companyId: "" }, "access")).toBeNull();
    expect(toStaffClaims(null, "access")).toBeNull();
  });
});

describe("getSession", () => {
  it("accepts a real staff access token", async () => {
    jar.set("access_token", await sign(staff));
    expect(await getSession()).toMatchObject({ userId: "u1", companyId: "co1", role: "Admin" });
  });
  it("falls back to a valid refresh token", async () => {
    jar.set("refresh_token", await sign({ ...staff, _type: "refresh" }));
    expect(await getSession()).toMatchObject({ userId: "u1", role: "Admin" });
  });
  it("REJECTS a client-portal token in the access_token cookie", async () => {
    jar.set("access_token", await sign({ clientId: "c1", companyId: "co1", _type: "portal" }));
    expect(await getSession()).toBeNull();
  });
  it("rejects a portal token in the refresh_token cookie too", async () => {
    jar.set("refresh_token", await sign({ clientId: "c1", companyId: "co1", _type: "portal" }));
    expect(await getSession()).toBeNull();
  });
  it("rejects a superadmin token", async () => {
    jar.set("access_token", await sign({ adminId: "a1", username: "root", _type: "superadmin" }));
    expect(await getSession()).toBeNull();
  });
  it("rejects a refresh token used as the access token (but a refresh cookie still works)", async () => {
    jar.set("access_token", await sign({ ...staff, _type: "refresh" }));
    expect(await getSession()).toBeNull();
  });
  it("still rejects a staff token whose company no longer exists", async () => {
    jar.set("access_token", await sign({ ...staff, companyId: "gone" }));
    expect(await getSession()).toBeNull();
  });
});
