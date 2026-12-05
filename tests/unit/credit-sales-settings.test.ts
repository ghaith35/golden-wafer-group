import { expect, it, vi } from "vitest";

const { getSession, upsert, update } = vi.hoisted(() => ({
  getSession: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getSession }));
vi.mock("@/lib/db", () => ({ prisma: { companySettings: { upsert, update } } }));

import { PATCH } from "@/app/api/settings/route";

it("lets only company admins switch credit sales on and off", async () => {
  const request = (enabled: boolean) => new Request("http://localhost/api/settings", {
    method: "PATCH",
    body: JSON.stringify({ creditSalesEnabled: enabled, oversellAllowed: true }),
  });
  getSession.mockResolvedValue({ companyId: "company-1", role: "Livreur" });
  expect((await PATCH(request(true))).status).toBe(403);
  expect(update).not.toHaveBeenCalled();

  getSession.mockResolvedValue({ companyId: "company-1", role: "Admin" });
  upsert.mockResolvedValue({ id: "settings-1" });
  for (const enabled of [true, false]) {
    update.mockResolvedValue({ creditSalesEnabled: enabled });
    const response = await PATCH(request(enabled));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ creditSalesEnabled: enabled });
    expect(upsert).toHaveBeenLastCalledWith(expect.objectContaining({ where: { companyId: "company-1" } }));
    expect(update).toHaveBeenLastCalledWith({
      where: { id: "settings-1" },
      data: { creditSalesEnabled: enabled },
    });
  }
});

it("persists a ticket logo preset and rejects custom URLs", async () => {
  update.mockClear();
  getSession.mockResolvedValue({ companyId: "company-1", role: "Admin" });
  upsert.mockResolvedValue({ id: "settings-1" });
  const request = (ticketLogo: string) => new Request("http://localhost/api/settings", {
    method: "PATCH",
    body: JSON.stringify({ ticketLogo }),
  });

  expect((await PATCH(request("https://example.com/logo.jpg"))).status).toBe(400);
  expect(update).not.toHaveBeenCalled();

  for (const ticketLogo of ["gold-truck", "default"]) {
    update.mockResolvedValue({ ticketLogo });
    const response = await PATCH(request(ticketLogo));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ticketLogo });
    expect(update).toHaveBeenLastCalledWith({
      where: { id: "settings-1" },
      data: { ticketLogo },
    });
  }
});
