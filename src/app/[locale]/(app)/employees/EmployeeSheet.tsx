"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BadgeCheck, Banknote, HandCoins, Target, Truck, UserRound } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AnimatedText } from "@/components/motion/AnimatedText";
import { toast } from "@/lib/toast";
import { celebrate } from "@/lib/celebrate";
import { haptic } from "@/lib/motion";
import { dzMoney, fmtDT } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { EmployeeRow } from "@/lib/employees/service";
import { ALLOWANCES, ALLOWANCE_DEFAULTS, money2, OBJECTIVE_FIRST, OBJECTIVE_STEP, type Compensation } from "@/lib/employees/payroll";
import { objectiveTiersSchema } from "@/lib/employees/validation";

export type SheetTab = "payslip" | "advances" | "profile";

type Preview = {
  base: number; bonus: number; deduction: number; outstanding: number;
  gross: number; advancesDeducted: number; advancesCarried: number; net: number;
  discipline: number; responsibility: number; seniority: number;
  objectiveEnabled: boolean; objectiveSales: number; objectiveRateBps: number; objectiveBonus: number;
  objectiveEligibleRateBps: number; objectiveEligibleBonus: number; objectiveManual: boolean; includeObjective: boolean;
  objectiveVanName: string | null; objectiveNextTarget: number | null; objectiveNextRateBps: number | null;
  paid: { id: string; net: number; paidAt: string } | null;
};
type Advance = { id: string; amount: number; remaining: number; date: string; note: string | null };
type Slip = { id: string; year: number; month: number; net: number; paidAt: string };

/// Text boxes keep what you type (no clamping mid-keystroke); parse on use.
const amountValue = (s: string) => Number(s.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16)).replace(/[,٫]/, ".").replace(/[\s٬]/g, ""));
const num = (s: string) => {
  const n = amountValue(s);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const validAmount = (s: string) => {
  const amount = amountValue(s);
  return Number.isFinite(amount) && amount >= 0 && amount <= 100_000_000;
};
const inputCls = "h-11 w-full rounded-lg border border-(--border-default) bg-(--bg-surface) px-3 text-sm font-bold tabular-nums outline-none focus:border-(--brand-500)";

async function send(url: string, method: string, body: unknown) {
  try {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, error: (data as { error?: string }).error };
  } catch {
    return { ok: false };
  }
}

export function EmployeeSheet({
  row, year, month, monthLabel, initialTab, onClose, onChanged,
}: {
  row: EmployeeRow; year: number; month: number; monthLabel: string; initialTab: SheetTab;
  onClose: () => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations("employees");
  const locale = useLocale();
  const e = row.employee;
  const on = !!e?.isActive;
  const [tab, setTab] = useState<SheetTab>(on ? initialTab : "profile");
  const [busy, setBusy] = useState(false);

  const errMsg = (code?: string) => (code === "already_paid" ? t("errAlreadyPaid") : code === "inactive" ? t("errInactive") : code === "payroll_changed" ? t("errPayrollChanged") : t("errGeneric"));

  // ── profile (also the "put on payroll" form) ──
  const [salary, setSalary] = useState(e ? String(e.salary) : "");
  const [compensation, setCompensation] = useState(() => ({
    discipline: { enabled: e?.compensation.discipline.enabled ?? false, amount: String(e?.compensation.discipline.amount ?? ALLOWANCE_DEFAULTS.discipline) },
    responsibility: { enabled: e?.compensation.responsibility.enabled ?? false, amount: String(e?.compensation.responsibility.amount ?? ALLOWANCE_DEFAULTS.responsibility) },
    seniority: { enabled: e?.compensation.seniority.enabled ?? false, amount: String(e?.compensation.seniority.amount ?? ALLOWANCE_DEFAULTS.seniority) },
    objectiveEnabled: e?.compensation.objectiveEnabled ?? true,
  }));
  const [position, setPosition] = useState(e?.position ?? "");
  const [tiers, setTiers] = useState(() => e?.compensation.objectiveTiers?.map((tier) => ({
    target: String(tier.target), rate: String(tier.rateBps / 100),
  })) ?? null);
  const parsedTiers = tiers === null ? null : objectiveTiersSchema.safeParse(tiers.map((tier) => ({
    target: amountValue(tier.target), rateBps: Math.round(amountValue(tier.rate) * 100),
  })));
  const [nationalId, setNationalId] = useState(e?.nationalId ?? "");
  const [hireDate, setHireDate] = useState((e?.hireDate ?? new Date().toISOString()).slice(0, 10));
  const [notes, setNotes] = useState(e?.notes ?? "");

  async function saveProfile() {
    if (compensation.objectiveEnabled && parsedTiers && !parsedTiers.success) return;
    setBusy(true);
    try {
      const payPlan: Compensation = {
        discipline: { ...compensation.discipline, amount: num(compensation.discipline.amount) },
        responsibility: { ...compensation.responsibility, amount: num(compensation.responsibility.amount) },
        seniority: { ...compensation.seniority, amount: num(compensation.seniority.amount) },
        objectiveEnabled: compensation.objectiveEnabled,
        objectiveTiers: parsedTiers?.success === false ? undefined : parsedTiers?.data ?? null,
      };
      const body = { salary: num(salary), compensation: payPlan, position: position || null, nationalId: nationalId || null, notes: notes || null, hireDate };
      const r = e
        ? await send(`/api/employees/${e.id}`, "PATCH", { ...body, ...(on ? {} : { isActive: true }) })
        : await send("/api/employees", "POST", { ...body, userId: row.userId });
      if (!r.ok) { toast.error(errMsg(r.error)); return; }
      toast.success(e && on ? t("saved") : t("onToast"));
      await onChanged();
      if (!on) setTab("payslip");
    } finally { setBusy(false); }
  }

  // ── payslip ──
  const [bonus, setBonus] = useState("");
  const [deduction, setDeduction] = useState("");
  const [reason, setReason] = useState("");
  const [includeObjective, setIncludeObjective] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [slips, setSlips] = useState<Slip[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!e || !on) return;
    const ctl = new AbortController();
    const id = window.setTimeout(async () => {
      const qs = new URLSearchParams({ year: String(year), month: String(month), bonus: String(num(bonus)), deduction: String(num(deduction)), includeObjective: String(includeObjective) });
      const res = await fetch(`/api/employees/${e.id}/payslips?${qs}`, { signal: ctl.signal, cache: "no-store" }).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => null) : null;
      if (!ctl.signal.aborted) {
        setPreview(data);
        setPreviewError(!data);
      }
    }, 200);
    return () => { window.clearTimeout(id); ctl.abort(); };
  }, [e, on, year, month, bonus, deduction, includeObjective, reloadKey]);

  useEffect(() => {
    if (!e || !on) return;
    let live = true;
    void fetch(`/api/employees/${e.id}/payslips?history=1`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (live) setSlips(d); });
    return () => { live = false; };
  }, [e, on, reloadKey]);

  async function pay() {
    if (!e || !preview) return;
    setBusy(true);
    try {
      const r = await send(`/api/employees/${e.id}/payslips`, "POST", {
        year, month, bonus: num(bonus), deduction: num(deduction), deductionNote: reason || null, includeObjective, expectedNet: preview.net,
      });
      if (!r.ok) { setReloadKey((k) => k + 1); toast.error(errMsg(r.error)); return; }
      celebrate();
      haptic("success");
      toast.success(t("paidToast"));
      setBonus(""); setDeduction(""); setReason("");
      setIncludeObjective(false);
      setReloadKey((k) => k + 1);
      await onChanged();
    } finally { setBusy(false); }
  }

  // ── advances ──
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [advances, setAdvances] = useState<Advance[]>([]);
  useEffect(() => {
    if (!e || !on) return;
    let live = true;
    void fetch(`/api/employees/${e.id}/advances`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (live) setAdvances(d); });
    return () => { live = false; };
  }, [e, on, reloadKey]);

  async function giveAdvance() {
    if (!e || num(amount) <= 0) return;
    setBusy(true);
    try {
      const r = await send(`/api/employees/${e.id}/advances`, "POST", { amount: num(amount), note: note || null });
      if (!r.ok) { toast.error(errMsg(r.error)); return; }
      toast.success(t("advanceToast"));
      setAmount(""); setNote("");
      setReloadKey((k) => k + 1);
      await onChanged();
    } finally { setBusy(false); }
  }

  const tabs: Array<{ key: SheetTab; label: string; icon: React.ReactNode }> = [
    { key: "payslip", label: t("payslip"), icon: <Banknote size={14} /> },
    { key: "advances", label: t("advances"), icon: <HandCoins size={14} /> },
    { key: "profile", label: t("edit"), icon: <UserRound size={14} /> },
  ];
  const rate = (bps: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(bps / 10_000);
  const fixedPay = ALLOWANCES.reduce((total, key) => total + (compensation[key].enabled ? num(compensation[key].amount) : 0), num(salary));
  const payPlanValid = validAmount(salary) && ALLOWANCES.every((key) => validAmount(compensation[key].amount))
    && (!compensation.objectiveEnabled || (parsedTiers?.success ?? true));
  const adjustmentsValid = validAmount(bonus) && validAmount(deduction);
  const previewReady = adjustmentsValid && preview && preview.bonus === money2(num(bonus)) && preview.deduction === money2(num(deduction)) && preview.includeObjective === includeObjective;

  return (
    <Modal open onClose={onClose} title={row.fullName} subtitle={on ? monthLabel : t("toggleOn")} icon={<Banknote size={18} />} width="lg">
      <div className="space-y-4">
        {on && (
          <div role="tablist" className="grid grid-cols-3 gap-1 rounded-xl bg-(--bg-sunken) p-1">
            {tabs.map((x) => (
              <button
                key={x.key}
                type="button"
                role="tab"
                aria-selected={tab === x.key}
                onClick={() => { haptic("select"); setTab(x.key); }}
                className={cn("flex h-10 items-center justify-center gap-1.5 rounded-lg text-xs font-black transition", tab === x.key ? "bg-(--bg-surface) text-(--brand-600) shadow" : "text-(--text-secondary)")}
              >
                {x.icon}{x.label}
              </button>
            ))}
          </div>
        )}

        {/* ── Payslip ── */}
        {on && tab === "payslip" && (
          <div className="space-y-3">
            {previewError && (
              <div role="alert" className="flex items-center justify-between gap-2 rounded-xl bg-red-500/10 p-2.5 text-sm">
                {t("errGeneric")}
                <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>{t("retryPreview")}</Button>
              </div>
            )}
            {preview?.objectiveVanName && (preview.paid || preview.objectiveEnabled) && (
              <section className="rounded-2xl border border-emerald-500/25 bg-linear-to-br from-emerald-500/12 to-(--bg-overlay) p-3.5 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="grid size-10 place-items-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"><Target size={19} aria-hidden /></span>
                    <div><h3 className="text-sm font-black">{t("objective")}</h3><p className="inline-flex items-center gap-1 text-xs text-(--text-secondary)"><Truck size={13} aria-hidden /> <bdi>{preview.objectiveVanName}</bdi></p></div>
                  </div>
                  <bdi className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-black text-emerald-800 dark:text-emerald-300">{rate(preview.objectiveEligibleRateBps)}</bdi>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="rounded-xl bg-(--bg-overlay) p-2.5"><p className="text-xs text-(--text-secondary)">{t("objectiveSales")}</p><bdi className="text-sm font-black">{dzMoney(preview.objectiveSales, 2)}</bdi></div>
                  <div className="rounded-xl bg-(--bg-overlay) p-2.5"><p className="text-xs text-(--text-secondary)">{t(preview.objectiveManual ? "objectiveEligibleBonus" : "objectiveBonus")}</p><bdi className="text-sm font-black">{dzMoney(preview.objectiveEligibleBonus, 2)}</bdi></div>
                </div>
                {preview.objectiveManual && preview.objectiveEligibleBonus > 0 && (
                  <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2 text-sm font-bold">
                    <input type="checkbox" className="size-5 shrink-0 accent-emerald-600" checked={includeObjective}
                      onChange={(event) => setIncludeObjective(event.target.checked)} />
                    {t("objectiveInclude")}
                  </label>
                )}
                {!preview.paid && preview.objectiveNextTarget !== null && preview.objectiveNextRateBps !== null && (
                  <div className="mt-3 space-y-1.5">
                    <div className="flex flex-wrap justify-between gap-1 text-xs font-semibold text-(--text-secondary)">
                      <span>{t("nextObjective")}</span><bdi>{dzMoney(preview.objectiveNextTarget, 2)} · {rate(preview.objectiveNextRateBps)}</bdi>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-emerald-500/15" aria-hidden>
                      <div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.min(100, Math.max(0, preview.objectiveSales / preview.objectiveNextTarget * 100))}%` }} />
                    </div>
                  </div>
                )}
              </section>
            )}
            {preview && !preview.paid && preview.objectiveEnabled && !preview.objectiveVanName && <p className="rounded-xl bg-(--bg-sunken) p-2.5 text-xs text-(--text-secondary)">{t("objectiveNoVan")}</p>}
            {preview?.paid ? (
              <div className="gw-bump flex items-center gap-3 rounded-2xl bg-emerald-500/10 p-4 text-emerald-600">
                <BadgeCheck size={26} />
                <div>
                  <div className="text-sm font-black">{t("paid")} · <span className="tabular-nums" dir="ltr">{dzMoney(preview.paid.net)}</span></div>
                  <div className="text-[11px] font-bold opacity-80">{t("paidOn")} {fmtDT(preview.paid.paidAt, document.documentElement.lang || "fr")}</div>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-[11px] font-black text-(--text-tertiary)">{t("bonus")}
                    <input className={inputCls} dir="ltr" inputMode="decimal" value={bonus} onChange={(ev) => setBonus(ev.target.value)} placeholder="0" />
                  </label>
                  <label className="space-y-1 text-[11px] font-black text-(--text-tertiary)">{t("deduction")}
                    <input className={inputCls} dir="ltr" inputMode="decimal" value={deduction} onChange={(ev) => setDeduction(ev.target.value)} placeholder="0" />
                  </label>
                </div>
                {num(deduction) > 0 && <Input placeholder={t("deductionNote")} value={reason} onChange={(ev) => setReason(ev.target.value)} />}
                {!adjustmentsValid && <p className="text-xs font-bold text-(--semantic-danger)">{t("invalidAmount")}</p>}
                <div className="space-y-1.5 rounded-2xl bg-(--bg-sunken) p-3 text-sm font-bold">
                  <Line label={t("base")} value={preview?.base ?? e?.salary ?? 0} />
                  {preview && ALLOWANCES.map((key) => preview[key] > 0 && <Line key={key} label={t(key)} value={preview[key]} sign="+" />)}
                  {(preview?.objectiveBonus ?? 0) > 0 && <Line label={t("objectiveBonus")} value={preview!.objectiveBonus} sign="+" />}
                  {(preview?.bonus ?? 0) > 0 && <Line label={t("bonus")} value={preview!.bonus} sign="+" />}
                  {(preview?.deduction ?? 0) > 0 && <Line label={t("deduction")} value={preview!.deduction} sign="−" />}
                  {(preview?.advancesDeducted ?? 0) > 0 && <Line label={t("advancesRecovered")} value={preview!.advancesDeducted} sign="−" />}
                  {(preview?.advancesCarried ?? 0) > 0 && (
                    <div className="text-[11px] font-bold text-amber-600">
                      <span className="tabular-nums" dir="ltr">{dzMoney(preview!.advancesCarried)}</span> {t("carried")}
                    </div>
                  )}
                  <div className="flex items-center justify-between border-t border-(--border-default) pt-2 text-base font-black">
                    <span>{t("net")}</span>
                    <span className="tabular-nums text-(--brand-600)" dir="ltr"><AnimatedText text={dzMoney(preview?.net ?? 0)} /></span>
                  </div>
                </div>
                <p className="text-[11px] font-bold text-(--text-tertiary)">{t("booked")}</p>
                <Button className="w-full" disabled={busy || !previewReady || (e?.salary ?? 0) <= 0} onClick={pay}>
                  <Banknote size={16} className="me-2" />{t("markPaid")}
                </Button>
                {(e?.salary ?? 0) <= 0 && <p className="text-[11px] font-bold text-red-500">{t("salaryZero")}</p>}
              </>
            )}
            {preview?.paid && (
              <div className="space-y-1.5 rounded-2xl bg-(--bg-sunken) p-3 text-sm font-bold">
                <Line label={t("base")} value={preview.base} />
                {ALLOWANCES.map((key) => preview[key] > 0 && <Line key={key} label={t(key)} value={preview[key]} sign="+" />)}
                {preview.objectiveBonus > 0 && <Line label={t("objectiveBonus")} value={preview.objectiveBonus} sign="+" />}
                {preview.bonus > 0 && <Line label={t("bonus")} value={preview.bonus} sign="+" />}
                {preview.deduction > 0 && <Line label={t("deduction")} value={preview.deduction} sign="−" />}
                {preview.advancesDeducted > 0 && <Line label={t("advancesRecovered")} value={preview.advancesDeducted} sign="−" />}
              </div>
            )}
            {slips.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-black uppercase tracking-wide text-(--text-tertiary)">{t("history")}</div>
                {slips.map((s) => (
                  <div key={s.id} className="flex items-center justify-between rounded-lg border border-(--border-default) px-3 py-2 text-xs font-bold">
                    <span className="tabular-nums" dir="ltr">{String(s.month).padStart(2, "0")}/{s.year}</span>
                    <span className="tabular-nums" dir="ltr">{dzMoney(s.net)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── Advances ── */}
        {on && tab === "advances" && (
          <div className="space-y-3">
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <input className={inputCls} dir="ltr" inputMode="decimal" value={amount} onChange={(ev) => setAmount(ev.target.value)} placeholder={t("advanceAmount")} />
              <Button disabled={busy || num(amount) <= 0} onClick={giveAdvance}>{t("giveAdvance")}</Button>
            </div>
            <Input placeholder={t("advanceNote")} value={note} onChange={(ev) => setNote(ev.target.value)} />
            {row.outstanding > 0 && (
              <div className="rounded-xl bg-amber-500/10 p-3 text-xs font-black text-amber-600">
                {t("outstanding")}: <span className="tabular-nums" dir="ltr">{dzMoney(row.outstanding)}</span>
              </div>
            )}
            <div className="space-y-1">
              <div className="text-[11px] font-black uppercase tracking-wide text-(--text-tertiary)">{t("advanceHistory")}</div>
              {advances.length === 0 && <div className="py-3 text-center text-xs font-bold text-(--text-tertiary)">{t("noAdvances")}</div>}
              {advances.map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-(--border-default) px-3 py-2 text-xs font-bold">
                  <div className="min-w-0">
                    <div className="tabular-nums" dir="ltr">{dzMoney(a.amount)}</div>
                    <div className="truncate text-[10px] text-(--text-tertiary)">{fmtDT(a.date, document.documentElement.lang || "fr")}{a.note ? ` · ${a.note}` : ""}</div>
                  </div>
                  <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-black", a.remaining > 0 ? "bg-amber-500/15 text-amber-600" : "bg-emerald-500/15 text-emerald-600")}>
                    {a.remaining > 0 ? <><span className="tabular-nums" dir="ltr">{dzMoney(a.remaining)}</span> {t("remaining")}</> : <BadgeCheck size={12} />}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── Profile / put on payroll ── */}
        {tab === "profile" && (
          <div className="space-y-3">
            <label className="block space-y-1 text-[11px] font-black text-(--text-tertiary)">{t("base")}
              <input className={inputCls} dir="ltr" inputMode="decimal" value={salary} onChange={(ev) => setSalary(ev.target.value)} placeholder="0" autoFocus={!on} />
            </label>
            <section className="space-y-2 rounded-2xl border border-(--border-default) p-3">
              <h3 className="text-sm font-black">{t("allowances")}</h3>
              {ALLOWANCES.map((key) => (
                <div key={key} className={cn("flex items-center justify-between gap-3 rounded-xl border p-2", compensation[key].enabled ? "border-(--brand-500)/40 bg-(--brand-500)/8" : "border-(--border-default)")}>
                  <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm font-bold">
                    <input className="size-5 shrink-0 accent-(--brand-500)" type="checkbox" checked={compensation[key].enabled}
                      onChange={(ev) => setCompensation((c) => ({ ...c, [key]: { ...c[key], enabled: ev.target.checked } }))} />
                    <span>{t(key)}</span>
                  </label>
                  <Input aria-label={t("allowanceAmount", { name: t(key) })} aria-invalid={!validAmount(compensation[key].amount)} dir="ltr" inputMode="decimal"
                    value={compensation[key].amount} disabled={!compensation[key].enabled}
                    onChange={(ev) => setCompensation((c) => ({ ...c, [key]: { ...c[key], amount: ev.target.value } }))}
                    className="w-24 shrink-0 text-end font-bold tabular-nums disabled:opacity-50 sm:w-32" />
                </div>
              ))}
              <div className="flex items-center justify-between gap-2 border-t border-(--border-default) pt-2 text-sm font-black">
                <span>{t("fixedPay")}</span><bdi>{dzMoney(fixedPay, 2)}</bdi>
              </div>
            </section>
            <section className="rounded-2xl border border-emerald-500/20 bg-emerald-500/8 p-3">
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-black">
                <input className="size-5 shrink-0 accent-emerald-600" type="checkbox" checked={compensation.objectiveEnabled}
                  onChange={(ev) => setCompensation((c) => ({ ...c, objectiveEnabled: ev.target.checked }))} />
                {t("objective")}
              </label>
              {compensation.objectiveEnabled && (
                <div className="space-y-2">
                  <select aria-label={t("objectiveSchedule")} className={inputCls} value={tiers ? "custom" : "standard"}
                    onChange={(event) => setTiers(event.target.value === "custom" ? [
                      { target: String(OBJECTIVE_FIRST), rate: "1" },
                      { target: String(OBJECTIVE_FIRST + OBJECTIVE_STEP), rate: "1.5" },
                    ] : null)}>
                    <option value="standard">{t("objectiveStandard")}</option>
                    <option value="custom">{t("objectiveCustom")}</option>
                  </select>
                  {tiers === null ? <p className="text-xs text-(--text-secondary)">{t("objectiveRule")}</p> : (
                    <>
                      {tiers.map((tier, index) => (
                        <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                          <label className="text-xs font-bold">{t("objectiveTarget")}
                            <Input dir="ltr" inputMode="decimal" value={tier.target}
                              onChange={(event) => setTiers(tiers.map((item, i) => i === index ? { ...item, target: event.target.value } : item))} />
                          </label>
                          <label className="text-xs font-bold">{t("objectiveRate")}
                            <Input dir="ltr" inputMode="decimal" value={tier.rate}
                              onChange={(event) => setTiers(tiers.map((item, i) => i === index ? { ...item, rate: event.target.value } : item))} />
                          </label>
                          <Button type="button" variant="ghost" disabled={tiers.length === 1}
                            onClick={() => setTiers(tiers.filter((_, i) => i !== index))}>{t("objectiveRemoveTier")}</Button>
                        </div>
                      ))}
                      <Button type="button" variant="ghost"
                        onClick={() => setTiers([...tiers, { target: "", rate: "" }])}>{t("objectiveAddTier")}</Button>
                      {parsedTiers && !parsedTiers.success && <p className="text-xs text-(--semantic-danger)">{t("objectiveInvalidTiers")}</p>}
                    </>
                  )}
                </div>
              )}
              {row.vanName && <p className="mt-1 flex items-center gap-1.5 text-xs font-bold"><Truck size={14} aria-hidden /> <bdi>{row.vanName}</bdi></p>}
            </section>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-[11px] font-black text-(--text-tertiary)">{t("position")}
                <Input value={position} onChange={(ev) => setPosition(ev.target.value)} />
              </label>
              <label className="space-y-1 text-[11px] font-black text-(--text-tertiary)">{t("nationalId")}
                <Input value={nationalId} onChange={(ev) => setNationalId(ev.target.value)} />
              </label>
            </div>
            <label className="block space-y-1 text-[11px] font-black text-(--text-tertiary)">{t("hireDate")}
              <Input type="date" value={hireDate} onChange={(ev) => setHireDate(ev.target.value)} />
            </label>
            <label className="block space-y-1 text-[11px] font-black text-(--text-tertiary)">{t("notes")}
              <Input value={notes} onChange={(ev) => setNotes(ev.target.value)} />
            </label>
            {!payPlanValid && <p className="text-xs font-bold text-(--semantic-danger)">{t("invalidAmount")}</p>}
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={onClose}>{t("cancel")}</Button>
              <Button className="flex-1" disabled={busy || !payPlanValid || num(salary) <= 0} onClick={saveProfile}>{on ? t("save") : t("toggleOn")}</Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function Line({ label, value, sign }: { label: string; value: number; sign?: "+" | "−" }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-(--text-secondary)">{label}</span>
      <span className="tabular-nums" dir="ltr">{sign ? `${sign} ` : ""}{dzMoney(value, 2)}</span>
    </div>
  );
}
