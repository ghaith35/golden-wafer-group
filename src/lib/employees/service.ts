import { prisma } from "@/lib/db";
import { ensureSeasonFor } from "@/lib/docs/sequences";
import { allocateFifo, computeNet, computeObjective, money2, payrollMonthRange, type Compensation, type ObjectiveTier } from "./payroll";
import { objectiveTiersSchema } from "./validation";

/// Payroll service. Every call is company-scoped. Money always flows through
/// the regular `Expense` table (type "Salaires") so cash and reports stay right.

export const SALARY_TYPE_NAME = "Salaires";

export class EmployeeError extends Error {
  constructor(public code: "not_found" | "already_paid" | "already_employee" | "bad_user" | "inactive" | "payroll_changed") {
    super(code);
  }
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

const num = (d: unknown) => Number(d ?? 0);

const assignedVans = { where: { kind: "VAN" as const }, select: { id: true, name: true } };
type Van = { id: string; name: string };
type CompensationFields = {
  salary: unknown;
  disciplineEnabled: boolean; disciplineAmount: unknown;
  responsibilityEnabled: boolean; responsibilityAmount: unknown;
  seniorityEnabled: boolean; seniorityAmount: unknown;
  objectiveEnabled: boolean;
  objectiveTiers: string | null;
};

function tiersOf(employee: { objectiveTiers: string | null }): ObjectiveTier[] | null {
  return employee.objectiveTiers ? objectiveTiersSchema.parse(JSON.parse(employee.objectiveTiers)) : null;
}

function profileOf(e: CompensationFields): Compensation {
  return {
    discipline: { enabled: e.disciplineEnabled, amount: num(e.disciplineAmount) },
    responsibility: { enabled: e.responsibilityEnabled, amount: num(e.responsibilityAmount) },
    seniority: { enabled: e.seniorityEnabled, amount: num(e.seniorityAmount) },
    objectiveEnabled: e.objectiveEnabled,
    objectiveTiers: tiersOf(e),
  };
}

function profileData(p: Compensation | undefined) {
  if (!p) return {};
  return {
    disciplineEnabled: p.discipline.enabled, disciplineAmount: money2(p.discipline.amount),
    responsibilityEnabled: p.responsibility.enabled, responsibilityAmount: money2(p.responsibility.amount),
    seniorityEnabled: p.seniority.enabled, seniorityAmount: money2(p.seniority.amount),
    objectiveEnabled: p.objectiveEnabled,
    objectiveTiers: p.objectiveTiers === undefined ? undefined : p.objectiveTiers && JSON.stringify(p.objectiveTiers),
  };
}

async function salesForVans(db: Pick<Tx, "sale">, companyId: string, vanIds: string[], year: number, month: number) {
  if (!vanIds.length) return new Map<string, number>();
  const rows = await db.sale.groupBy({
    by: ["locationId"],
    where: {
      companyId,
      locationId: { in: vanIds },
      date: payrollMonthRange(year, month),
      OR: [
        { kind: "TICKET", status: "DELIVERED" },
        { kind: "DELIVERY", status: { in: ["DELIVERED", "INVOICED"] } },
      ],
    },
    _sum: { total: true },
  });
  return new Map(rows.flatMap((row) => row.locationId ? [[row.locationId, money2(num(row._sum.total))] as const] : []));
}

export async function loadDriverObjective(companyId: string, userId: string, vanId: string, day: string) {
  const employee = await prisma.employee.findFirst({
    where: {
      companyId, userId, isActive: true, objectiveEnabled: true,
      user: { assignedVans: { some: { id: vanId, companyId, kind: "VAN" } } },
    },
    select: { objectiveTiers: true },
  });
  if (!employee) return null;
  const [year, month] = day.split("-").map(Number);
  const sales = (await salesForVans(prisma, companyId, [vanId], year, month)).get(vanId) ?? 0;
  return { sales, ...computeObjective(sales, tiersOf(employee)) };
}

function monthlyComponents(e: CompensationFields, van: Van | undefined, sales: number, includeObjective = false) {
  const objective = computeObjective(sales, tiersOf(e));
  const included = e.objectiveEnabled && (!e.objectiveTiers || includeObjective);
  return {
    baseSalary: num(e.salary),
    discipline: e.disciplineEnabled ? num(e.disciplineAmount) : 0,
    responsibility: e.responsibilityEnabled ? num(e.responsibilityAmount) : 0,
    seniority: e.seniorityEnabled ? num(e.seniorityAmount) : 0,
    objectiveSales: sales,
    objectiveRateBps: included ? objective.rateBps : 0,
    objectiveBonus: included ? objective.bonus : 0,
    objectiveVanName: e.objectiveEnabled ? van?.name ?? null : null,
  };
}

type Components = ReturnType<typeof monthlyComponents>;

function fixedMonthly(c: Components) {
  return money2(c.baseSalary + c.discipline + c.responsibility + c.seniority + c.objectiveBonus);
}

function paidComponents(slip: {
  baseSalary: unknown; discipline: unknown; responsibility: unknown; seniority: unknown;
  objectiveSales: unknown; objectiveRateBps: number; objectiveBonus: unknown; objectiveVanName: string | null;
}): Components {
  return {
    baseSalary: num(slip.baseSalary), discipline: num(slip.discipline), responsibility: num(slip.responsibility), seniority: num(slip.seniority),
    objectiveSales: num(slip.objectiveSales), objectiveRateBps: slip.objectiveRateBps, objectiveBonus: num(slip.objectiveBonus), objectiveVanName: slip.objectiveVanName,
  };
}

export async function monthlyPayrollByUser(companyId: string, year: number, month: number) {
  const range = payrollMonthRange(year, month);
  const employees = await prisma.employee.findMany({
    where: {
      companyId,
      OR: [
        { isActive: true, hireDate: { lt: range.lt }, OR: [{ endDate: null }, { endDate: { gte: range.gte } }] },
        { payslips: { some: { year, month } } },
      ],
    },
    include: {
      user: { select: { assignedVans } },
      payslips: { where: { year, month }, take: 1 },
    },
  });
  const sales = await salesForVans(prisma, companyId, employees.flatMap((e) => e.payslips.length || !e.objectiveEnabled ? [] : e.user.assignedVans.map((v) => v.id)), year, month);
  return new Map(employees.map((e) => {
    const van = e.user.assignedVans[0];
    const slip = e.payslips[0];
    const total = slip
      ? computeNet({ base: fixedMonthly(paidComponents(slip)), bonus: num(slip.bonus), deduction: num(slip.deduction), outstandingAdvances: 0 }).gross
      : fixedMonthly(monthlyComponents(e, van, van ? sales.get(van.id) ?? 0 : 0));
    return [e.userId, total] as const;
  }));
}

async function salaryTypeId(tx: Tx, companyId: string): Promise<string> {
  const found = await tx.expenseType.findFirst({ where: { companyId, name: SALARY_TYPE_NAME } });
  if (found) {
    if (!found.isActive) await tx.expenseType.update({ where: { id: found.id }, data: { isActive: true } });
    return found.id;
  }
  return (await tx.expenseType.create({ data: { companyId, name: SALARY_TYPE_NAME } })).id;
}

async function ownedEmployee(companyId: string, employeeId: string, db: Pick<Tx, "employee"> = prisma) {
  const emp = await db.employee.findFirst({
    where: { id: employeeId, companyId },
    include: { user: { select: { id: true, fullName: true, username: true, assignedVans } } },
  });
  if (!emp) throw new EmployeeError("not_found");
  return emp;
}

async function outstandingOf(client: Pick<Tx, "employeeAdvance">, employeeId: string) {
  const rows = await client.employeeAdvance.findMany({
    where: { employeeId, remaining: { gt: 0 } },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
    select: { id: true, remaining: true },
  });
  const list = rows.map((r) => ({ id: r.id, remaining: num(r.remaining) }));
  return { list, total: money2(list.reduce((s, a) => s + a.remaining, 0)) };
}

export type EmployeeRow = {
  userId: string;
  fullName: string;
  username: string;
  phone: string | null;
  role: string;
  userActive: boolean;
  vanName: string | null;
  monthlyPay: number;
  employee: null | {
    id: string; salary: number; hireDate: string; endDate: string | null; position: string | null;
    nationalId: string | null; notes: string | null; isActive: boolean; compensation: Compensation;
  };
  outstanding: number;
  paid: null | { id: string; net: number; paidAt: string; advancesDeducted: number };
};

/// Every staff user (Livreur / Vendeur) with their employee record (if any),
/// open advance balance and whether the given month is already paid.
export async function listEmployeeRows(companyId: string, year: number, month: number): Promise<EmployeeRow[]> {
  const users = await prisma.user.findMany({
    where: { companyId, role: { in: ["Livreur", "Vendeur"] } },
    orderBy: { fullName: "asc" },
    include: {
      assignedVans,
      employee: {
        include: {
          advances: { where: { remaining: { gt: 0 } }, select: { remaining: true } },
          payslips: { where: { year, month }, take: 1 },
        },
      },
    },
  });
  const payroll = await monthlyPayrollByUser(companyId, year, month);
  return users.map((u) => {
    const e = u.employee;
    const ps = e?.payslips[0];
    return {
      userId: u.id,
      fullName: u.fullName,
      username: u.username,
      phone: u.phone,
      role: u.role,
      userActive: u.isActive,
      vanName: u.assignedVans[0]?.name ?? null,
      monthlyPay: payroll.get(u.id) ?? 0,
      employee: e
        ? {
            id: e.id, salary: num(e.salary), hireDate: e.hireDate.toISOString(), endDate: e.endDate?.toISOString() ?? null,
            position: e.position, nationalId: e.nationalId, notes: e.notes, isActive: e.isActive, compensation: profileOf(e),
          }
        : null,
      outstanding: money2((e?.advances ?? []).reduce((s, a) => s + num(a.remaining), 0)),
      paid: ps ? { id: ps.id, net: num(ps.net), paidAt: ps.paidAt.toISOString(), advancesDeducted: num(ps.advancesDeducted) } : null,
    };
  });
}

type CreateInput = { userId: string; salary: number; compensation?: Compensation; hireDate?: string | null; position?: string | null; nationalId?: string | null; notes?: string | null };

/// The "Employee" toggle: creates the record, or re-activates a former one.
export async function enableEmployee(companyId: string, input: CreateInput) {
  const user = await prisma.user.findFirst({ where: { id: input.userId, companyId } });
  if (!user || user.role === "Admin") throw new EmployeeError("bad_user");
  const existing = await prisma.employee.findUnique({ where: { userId: user.id } });
  const data = {
    salary: money2(input.salary),
    ...profileData(input.compensation),
    ...(input.hireDate ? { hireDate: new Date(input.hireDate) } : {}),
    position: input.position?.trim() || null,
    nationalId: input.nationalId?.trim() || null,
    notes: input.notes?.trim() || null,
  };
  if (existing) {
    if (existing.isActive) throw new EmployeeError("already_employee");
    return prisma.employee.update({ where: { id: existing.id }, data: { ...data, isActive: true, endDate: null } });
  }
  return prisma.employee.create({ data: { companyId, userId: user.id, ...data } });
}

type PatchInput = {
  salary?: number; compensation?: Compensation; hireDate?: string | null; endDate?: string | null; position?: string | null;
  nationalId?: string | null; notes?: string | null; isActive?: boolean;
};

export async function updateEmployee(companyId: string, employeeId: string, p: PatchInput) {
  await ownedEmployee(companyId, employeeId);
  return prisma.employee.update({
    where: { id: employeeId },
    data: {
      ...(p.salary !== undefined ? { salary: money2(p.salary) } : {}),
      ...profileData(p.compensation),
      ...(p.hireDate !== undefined ? { hireDate: p.hireDate ? new Date(p.hireDate) : new Date() } : {}),
      ...(p.endDate !== undefined ? { endDate: p.endDate ? new Date(p.endDate) : null } : {}),
      ...(p.position !== undefined ? { position: p.position?.trim() || null } : {}),
      ...(p.nationalId !== undefined ? { nationalId: p.nationalId?.trim() || null } : {}),
      ...(p.notes !== undefined ? { notes: p.notes?.trim() || null } : {}),
      ...(p.isActive !== undefined ? { isActive: p.isActive } : {}),
      // Turning the toggle off stamps the end date; turning it on clears it.
      ...(p.isActive === false && p.endDate === undefined ? { endDate: new Date() } : {}),
      ...(p.isActive === true && p.endDate === undefined ? { endDate: null } : {}),
    },
  });
}

export async function listAdvances(companyId: string, employeeId: string) {
  await ownedEmployee(companyId, employeeId);
  const rows = await prisma.employeeAdvance.findMany({
    where: { employeeId },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: 100,
  });
  return rows.map((a) => ({
    id: a.id, amount: num(a.amount), remaining: num(a.remaining), date: a.date.toISOString(), note: a.note,
  }));
}

/// Cash advance: one transaction → advance row + Expense.
export async function giveAdvance(companyId: string, employeeId: string, input: { amount: number; date?: string | null; note?: string | null }) {
  const emp = await ownedEmployee(companyId, employeeId);
  if (!emp.isActive) throw new EmployeeError("inactive");
  const date = input.date ? new Date(input.date) : new Date();
  const amount = money2(input.amount);
  const season = await ensureSeasonFor(companyId, date);
  return prisma.$transaction(async (tx) => {
    const typeId = await salaryTypeId(tx, companyId);
    const expense = await tx.expense.create({
      data: {
        companyId, seasonId: season.id, typeId, amount, expenseDate: date,
        label: `Avance ${emp.user.fullName}`,
        description: input.note?.trim() || null,
      },
    });
    return tx.employeeAdvance.create({
      data: { companyId, employeeId, amount, remaining: amount, date, note: input.note?.trim() || null, expenseId: expense.id },
    });
  });
}

type SlipInput = { year: number; month: number; bonus?: number; includeObjective?: boolean; deduction?: number; deductionNote?: string | null; expectedNet?: number };

async function earnedComponents(db: Pick<Tx, "sale">, companyId: string, emp: Awaited<ReturnType<typeof ownedEmployee>>, { year, month, includeObjective }: SlipInput) {
  const van = emp.user.assignedVans[0];
  const totals = await salesForVans(db, companyId, van && emp.objectiveEnabled ? [van.id] : [], year, month);
  return monthlyComponents(emp, van, van ? totals.get(van.id) ?? 0 : 0, includeObjective);
}

/// Live preview — nothing is stored.
export async function previewPayslip(companyId: string, employeeId: string, input: SlipInput) {
  const emp = await ownedEmployee(companyId, employeeId);
  const paid = await prisma.payslip.findUnique({
    where: { employeeId_year_month: { employeeId, year: input.year, month: input.month } },
  });
  const { total } = await outstandingOf(prisma, employeeId);
  const components = paid ? paidComponents(paid) : await earnedComponents(prisma, companyId, emp, input);
  const objective = paid ? null : computeObjective(components.objectiveSales, tiersOf(emp));
  const bonus = paid ? num(paid.bonus) : money2(input.bonus ?? 0);
  const deduction = paid ? num(paid.deduction) : money2(input.deduction ?? 0);
  const calc = computeNet({ base: fixedMonthly(components), bonus, deduction, outstandingAdvances: total });
  return {
    ...components, base: components.baseSalary, bonus, deduction, objectiveEnabled: emp.objectiveEnabled,
    objectiveEligibleBonus: objective?.bonus ?? components.objectiveBonus,
    objectiveEligibleRateBps: objective?.rateBps ?? components.objectiveRateBps,
    objectiveManual: !paid && emp.objectiveTiers !== null,
    includeObjective: input.includeObjective ?? false,
    objectiveNextTarget: objective?.nextTarget ?? null,
    objectiveNextRateBps: objective?.nextRateBps ?? null,
    outstanding: total, ...calc,
    ...(paid ? { advancesDeducted: num(paid.advancesDeducted), advancesCarried: 0, net: num(paid.net) } : {}),
    paid: paid ? { id: paid.id, net: num(paid.net), paidAt: paid.paidAt.toISOString() } : null,
  };
}

/// Pays a month: payslip row + FIFO advance recovery + Expense, atomically.
/// The (employee, year, month) unique index makes a double payment impossible.
export async function payPayslip(companyId: string, employeeId: string, input: SlipInput) {
  const now = new Date();
  const owned = await ownedEmployee(companyId, employeeId);
  if (!owned.isActive) throw new EmployeeError("inactive");
  const season = await ensureSeasonFor(companyId, now);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE "employees" SET "salary" = "salary" WHERE "id" = ${employeeId} AND "companyId" = ${companyId}`;
    const emp = await ownedEmployee(companyId, employeeId, tx);
    if (!emp.isActive) throw new EmployeeError("inactive");
    const dup = await tx.payslip.findUnique({
      where: { employeeId_year_month: { employeeId, year: input.year, month: input.month } },
    });
    if (dup) throw new EmployeeError("already_paid");
    const { list, total } = await outstandingOf(tx, employeeId);
    const bonus = money2(input.bonus ?? 0);
    const deduction = money2(input.deduction ?? 0);
    const components = await earnedComponents(tx, companyId, emp, input);
    const calc = computeNet({ base: fixedMonthly(components), bonus, deduction, outstandingAdvances: total });
    if (input.expectedNet !== undefined && money2(input.expectedNet) !== calc.net) throw new EmployeeError("payroll_changed");
    for (const a of allocateFifo(list, calc.advancesDeducted)) {
      await tx.employeeAdvance.update({ where: { id: a.id }, data: { remaining: a.remaining } });
    }
    const typeId = await salaryTypeId(tx, companyId);
    const mm = String(input.month).padStart(2, "0");
    // Advances were already booked as expenses when handed out, so only the
    // cash actually paid now (the net) is a new expense.
    const expense = calc.net > 0
      ? await tx.expense.create({
          data: {
            companyId, seasonId: season.id, typeId, amount: calc.net, expenseDate: now,
            label: `Salaire ${emp.user.fullName} ${mm}/${input.year}`,
          },
        })
      : null;
    return tx.payslip.create({
      data: {
        companyId, employeeId, year: input.year, month: input.month,
        ...components, bonus, deduction,
        deductionNote: input.deductionNote?.trim() || null,
        advancesDeducted: calc.advancesDeducted, net: calc.net, expenseId: expense?.id ?? null,
      },
    });
  });
}

export async function listPayslips(companyId: string, employeeId: string) {
  await ownedEmployee(companyId, employeeId);
  const rows = await prisma.payslip.findMany({ where: { employeeId }, orderBy: [{ year: "desc" }, { month: "desc" }], take: 36 });
  return rows.map((p) => ({
    ...paidComponents(p), id: p.id, year: p.year, month: p.month, bonus: num(p.bonus), deduction: num(p.deduction),
    advancesDeducted: num(p.advancesDeducted), net: num(p.net), paidAt: p.paidAt.toISOString(),
  }));
}
