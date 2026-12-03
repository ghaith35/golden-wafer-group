import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ getSession }));

const require = createRequire(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "gw-client-search-"));
let prisma: typeof import("@/lib/db").prisma;
let GET: typeof import("@/app/api/clients/route").GET;

beforeAll(async () => {
  const file = join(root, "search.db");
  const Database = require("libsql");
  const db = new Database(file);
  db.exec(readFileSync(resolve(__dirname, "../../prisma/sqlite-init.sql"), "utf8"));
  db.close();
  process.env.DISTRIBUILI_DB = "local";
  process.env.DISTRIBUILI_SQLITE_URL = `file:${file}`;
  process.env.DISTRIBUILI_SQLITE_CLIENT = resolve(__dirname, "../../src/generated/prisma-sqlite");
  ({ prisma } = await import("@/lib/db"));
  ({ GET } = await import("@/app/api/clients/route"));
});

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(root, { recursive: true, force: true });
});

it("finds normalized fragments beyond the initial list and keeps results company scoped", async () => {
  const company = await prisma.company.create({ data: { name: "Search" } });
  const other = await prisma.company.create({ data: { name: "Other" } });
  getSession.mockResolvedValue({ companyId: company.id, role: "Livreur" });
  await prisma.customer.createMany({ data: [
    ...Array.from({ length: 301 }, (_, index) => ({ companyId: company.id, code: `CLT-${index}`, name: `A Shop ${index}` })),
    { companyId: company.id, code: "Z1", name: "Z Café Abdel-Rahmane Benali" },
    { companyId: company.id, code: "Z2", name: "Z Café Abdel-Rahmane Benali", isActive: false },
    { companyId: other.id, code: "Z3", name: "Z Café Abdel-Rahmane Benali" },
  ] });
  const query = new URLSearchParams({ q: "nali CAFE rah", activeOnly: "1" });
  const res = await GET(new Request(`http://localhost/api/clients?${query}`));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject([{ code: "Z1", name: "Z Café Abdel-Rahmane Benali" }]);
});
