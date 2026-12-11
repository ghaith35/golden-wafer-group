import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "gw-notification-preferences-"));
const dbFile = join(root, "test.db");
const session = { companyId: "", userId: "" };

vi.mock("@/lib/notifications/admin-session", () => ({ getNotificationAdmin: async () => session }));

let prisma: typeof import("@/lib/db").prisma;
let notifyAdmin: typeof import("@/lib/notifications/service").notifyAdmin;
let inbox: typeof import("@/app/api/notifications/route").GET;
let update: typeof import("@/app/api/notifications/preferences/route").PATCH;
let sameCompanyAdminId: string;
let otherCompany: typeof session;

beforeAll(async () => {
  const Database = require("libsql");
  const db = new Database(dbFile);
  db.exec(readFileSync(resolve(__dirname, "../../prisma/sqlite-init.sql"), "utf8"));
  db.close();
  vi.stubEnv("DISTRIBUILI_DB", "local");
  vi.stubEnv("DISTRIBUILI_SQLITE_URL", `file:${dbFile}`);
  vi.stubEnv("DISTRIBUILI_SQLITE_CLIENT", resolve(__dirname, "../../src/generated/prisma-sqlite"));
  vi.stubEnv("FCM_PROJECT_ID", "test-project");

  ({ prisma } = await import("@/lib/db"));
  ({ notifyAdmin } = await import("@/lib/notifications/service"));
  ({ GET: inbox } = await import("@/app/api/notifications/route"));
  ({ PATCH: update } = await import("@/app/api/notifications/preferences/route"));
  session.companyId = (await prisma.company.create({ data: { name: "Test" } })).id;
  async function createAdmin(companyId: string, username: string) {
    const { id } = await prisma.user.create({
      data: { companyId, username, fullName: username, passwordHash: "x", role: "Admin" },
    });
    await prisma.adminPushDevice.create({
      data: { companyId, userId: id, token: username, locale: "en" },
    });
    return id;
  }
  session.userId = await createAdmin(session.companyId, "first-admin");
  sameCompanyAdminId = await createAdmin(session.companyId, "second-admin");
  const otherCompanyId = (await prisma.company.create({ data: { name: "Other Company" } })).id;
  otherCompany = { companyId: otherCompanyId, userId: await createAdmin(otherCompanyId, "other-company-admin") };
});

afterAll(async () => {
  await prisma?.$disconnect();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("shares preferences across the Admin role within each company and separates paid and credit sales", async () => {
  const sale = (id: string, due: number, offList = false) =>
    prisma.$transaction((tx) => notifyAdmin(tx, session.companyId, "sale", id, new Date(), "/sales", { due, offList }));
  const inboxRequest = () => new Request("http://localhost/api/notifications");
  async function setPaidAlerts(enabled: boolean) {
    const response = await update(new Request("http://localhost/api/notifications/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "salePaid", enabled }),
    }));
    expect(response.status).toBe(200);
  }

  await sale("previous", 0);
  await setPaidAlerts(false);
  await sale("muted", 0);
  await prisma.$transaction((tx) => notifyAdmin(tx, otherCompany.companyId, "sale", "other", new Date(), "/sales", { due: 0 }));
  await sale("credit", 25);
  await sale("off-route", 0, true);
  await sale("off-route-credit", 12, true);
  session.userId = sameCompanyAdminId;
  await setPaidAlerts(true);
  await sale("muted", 0); // An event retried after enabling is still muted.
  await sale("new", 0);

  const first = await (await inbox(inboxRequest())).json();
  expect(first.unread).toBe(5);
  expect(first.rows.map(({ key }: { key: string }) => key).sort()).toEqual(
    ["sale:credit", "sale:new", "sale:off-route", "sale:off-route-credit", "sale:previous"],
  );
  const push = await prisma.adminPushDelivery.findMany({
    where: { token: "first-admin", availableAt: { not: null } },
    orderBy: { key: "asc" },
  });
  expect(push.map(({ key }) => key)).toEqual(["sale:credit", "sale:new", "sale:off-route", "sale:off-route-credit"]);

  expect(await prisma.adminPushDelivery.count({ where: { token: "second-admin", availableAt: { not: null } } })).toBe(4);
  expect(await prisma.adminPushDelivery.count({ where: { token: "other-company-admin", availableAt: { not: null } } })).toBe(1);

  Object.assign(session, otherCompany);
  const other = await (await inbox(inboxRequest())).json();
  expect(other.unread).toBe(1);
  expect(other.rows[0].key).toBe("sale:other");
});
