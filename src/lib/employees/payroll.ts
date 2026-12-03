/// Pure payroll maths (no DB) — shared by the preview API, the pay transaction
/// and the unit tests.

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const money2 = r2;

export const ALLOWANCE_DEFAULTS = { discipline: 6000, responsibility: 2000, seniority: 1000 } as const;
export const ALLOWANCES = ["discipline", "responsibility", "seniority"] as const;
export const OBJECTIVE_FIRST = 2_000_000;
export const OBJECTIVE_STEP = 1_000_000;

export type Allowance = (typeof ALLOWANCES)[number];
export type ObjectiveTier = { target: number; rateBps: number };
export type Compensation = Record<Allowance, { enabled: boolean; amount: number }> & {
  objectiveEnabled: boolean;
  objectiveTiers?: ObjectiveTier[] | null;
};

export function computeObjective(sales: number, tiers?: ObjectiveTier[] | null) {
  const roundedSales = r2(Math.max(0, sales));
  const level = Math.floor(roundedSales / OBJECTIVE_STEP);
  const defaultNextTarget = Math.max(OBJECTIVE_FIRST, (level + 1) * OBJECTIVE_STEP);
  const ordered = tiers?.slice().sort((a, b) => a.target - b.target);
  const rateBps = ordered
    ? ordered.filter((tier) => tier.target <= roundedSales).at(-1)?.rateBps ?? 0
    : level < 2 ? 0 : level * 50;
  const next = ordered
    ? ordered.find((tier) => tier.target > roundedSales)
    : { target: defaultNextTarget, rateBps: defaultNextTarget / OBJECTIVE_STEP * 50 };
  return {
    rateBps,
    bonus: r2(sales * rateBps / 10_000),
    nextTarget: next?.target ?? null,
    nextRateBps: next?.rateBps ?? null,
    goal: next ?? ordered?.at(-1),
    primaryGoal: ordered
      ? ordered.find((tier) => tier.rateBps === 100) ?? ordered[0]
      : { target: OBJECTIVE_FIRST, rateBps: 100 },
  };
}

/// Algiers is UTC+1. Use half-open bounds so a sale belongs to exactly one month.
export function payrollMonthRange(year: number, month: number) {
  return {
    gte: new Date(Date.UTC(year, month - 1, 1) - 3_600_000),
    lt: new Date(Date.UTC(year, month, 1) - 3_600_000),
  };
}

export type NetInput = {
  base: number;
  bonus?: number;
  deduction?: number;
  /// Sum of `remaining` over the employee's open advances.
  outstandingAdvances: number;
};

export type NetResult = {
  gross: number;
  /// Advances recovered this month — capped so the net never goes below 0.
  advancesDeducted: number;
  /// Advance balance still to recover in later months.
  advancesCarried: number;
  net: number;
};

/// net = base + bonus − deduction − advances. Advances are capped at what the
/// month can absorb; the rest carries over instead of making a negative payslip.
export function computeNet({ base, bonus = 0, deduction = 0, outstandingAdvances }: NetInput): NetResult {
  const gross = Math.max(0, r2(base + bonus - deduction));
  const outstanding = Math.max(0, r2(outstandingAdvances));
  const advancesDeducted = r2(Math.min(outstanding, gross));
  return {
    gross,
    advancesDeducted,
    advancesCarried: r2(outstanding - advancesDeducted),
    net: r2(gross - advancesDeducted),
  };
}

export type OpenAdvance = { id: string; remaining: number };

/// Spread `amount` over the oldest advances first. Returns the new remaining
/// balance for each advance that was touched.
export function allocateFifo(advances: OpenAdvance[], amount: number): Array<{ id: string; remaining: number; used: number }> {
  let left = r2(amount);
  const out: Array<{ id: string; remaining: number; used: number }> = [];
  for (const a of advances) {
    if (left <= 0) break;
    const used = r2(Math.min(a.remaining, left));
    if (used <= 0) continue;
    out.push({ id: a.id, remaining: r2(a.remaining - used), used });
    left = r2(left - used);
  }
  return out;
}
