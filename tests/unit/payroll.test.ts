import { describe, expect, it } from "vitest";
import { allocateFifo, computeNet, computeObjective, payrollMonthRange } from "@/lib/employees/payroll";

describe("monthly van objective", () => {
  it.each([
    [1_999_999.99, 0, 0, 2_000_000],
    [2_000_000, 100, 20_000, 3_000_000],
    [2_500_000, 100, 25_000, 3_000_000],
    [3_000_000, 150, 45_000, 4_000_000],
    [4_200_000, 200, 84_000, 5_000_000],
  ])("uses the highest achieved rate at %d DA", (sales, rateBps, bonus, nextTarget) => {
    expect(computeObjective(sales)).toMatchObject({ rateBps, bonus, nextTarget });
  });
  it("uses custom targets and shows progress through the last configured tier", () => {
    const tiers = [{ target: 2_400_000, rateBps: 150 }, { target: 1_600_000, rateBps: 100 }];
    expect(computeObjective(1_599_999.99, tiers)).toMatchObject({ rateBps: 0, bonus: 0, nextTarget: 1_600_000 });
    expect(computeObjective(1_600_000, tiers)).toMatchObject({ rateBps: 100, bonus: 16_000, nextTarget: 2_400_000, nextRateBps: 150 });
    expect(computeObjective(3_000_000, tiers)).toMatchObject({
      rateBps: 150, bonus: 45_000, nextTarget: null, goal: tiers[0], primaryGoal: tiers[1],
    });
  });
  it("begins the next payroll month at midnight in Algiers", () => {
    expect(payrollMonthRange(2027, 1)).toEqual({
      gte: new Date("2026-12-31T23:00:00Z"),
      lt: new Date("2027-01-31T23:00:00Z"),
    });
  });
});

describe("computeNet", () => {
  it("plain salary", () => {
    expect(computeNet({ base: 50000, outstandingAdvances: 0 })).toEqual({ gross: 50000, advancesDeducted: 0, advancesCarried: 0, net: 50000 });
  });
  it("bonus and deduction", () => {
    const r = computeNet({ base: 50000, bonus: 5000, deduction: 2000, outstandingAdvances: 0 });
    expect(r.gross).toBe(53000);
    expect(r.net).toBe(53000);
  });
  it("recovers advances from the month", () => {
    const r = computeNet({ base: 50000, outstandingAdvances: 15000 });
    expect(r).toMatchObject({ advancesDeducted: 15000, advancesCarried: 0, net: 35000 });
  });
  it("caps advances at the gross and carries the rest over", () => {
    const r = computeNet({ base: 30000, outstandingAdvances: 45000 });
    expect(r).toMatchObject({ advancesDeducted: 30000, advancesCarried: 15000, net: 0 });
  });
  it("never goes negative when deductions exceed pay", () => {
    const r = computeNet({ base: 1000, deduction: 5000, outstandingAdvances: 200 });
    expect(r.gross).toBe(0);
    expect(r.net).toBe(0);
    expect(r.advancesCarried).toBe(200);
  });
  it("rounds to cents", () => {
    expect(computeNet({ base: 100.005, outstandingAdvances: 0.1 + 0.2 }).net).toBe(99.71);
  });
});

describe("allocateFifo", () => {
  const adv = [{ id: "a", remaining: 10000 }, { id: "b", remaining: 5000 }, { id: "c", remaining: 8000 }];
  it("drains the oldest first", () => {
    expect(allocateFifo(adv, 12000)).toEqual([
      { id: "a", remaining: 0, used: 10000 },
      { id: "b", remaining: 3000, used: 2000 },
    ]);
  });
  it("touches nothing for zero", () => {
    expect(allocateFifo(adv, 0)).toEqual([]);
  });
  it("stops when the advances run out", () => {
    const out = allocateFifo(adv, 99999);
    expect(out.map((x) => x.remaining)).toEqual([0, 0, 0]);
  });
});
