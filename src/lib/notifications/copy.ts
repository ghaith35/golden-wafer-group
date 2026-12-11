import { dzMoney } from "@/lib/format";
import { resolveNotificationKind } from "./kinds";

const moneyFields = new Set(["total", "paid", "due", "balance", "previousTotal", "difference", "collected"]);

export function adminAlertCopy(kind: string, details: unknown) {
  const fields = details && typeof details === "object" && !Array.isArray(details)
    ? details as Record<string, unknown>
    : {};
  const values = Object.fromEntries(Object.entries(fields).map(([name, value]) => [
    name, typeof value === "number"
      ? (moneyFields.has(name) ? dzMoney(value, 2) : value)
      : typeof value === "string" ? value : "—",
  ]));
  return { values, kind: resolveNotificationKind(kind, fields) };
}
