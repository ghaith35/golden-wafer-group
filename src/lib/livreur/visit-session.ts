"use client";

import { algiersDayKey } from "@/lib/tournees/days";

type Visit = {
  clientId: string;
  day: string;
  listHref: string;
  clientHref: string;
  startedAt: number;
  hasDocument: boolean;
};

const VISIT_KEY = "dili-current-customer-visit";
export const VISIT_BACK_EVENT = "dili-customer-visit-back";

function saveVisit(visit: Visit) {
  try {
    sessionStorage.setItem(VISIT_KEY, JSON.stringify(visit));
  } catch { /* navigation and document saving still work when storage is unavailable */ }
}

export function beginCustomerVisit(visit: Omit<Visit, "startedAt" | "hasDocument">) {
  const activeVisit = { ...visit, startedAt: Date.now(), hasDocument: false };
  saveVisit(activeVisit);
  return activeVisit;
}

export function currentCustomerVisit(day: string, clientId?: string | null): Visit | null {
  try {
    const raw = sessionStorage.getItem(VISIT_KEY);
    if (!raw) return null;
    const visit = JSON.parse(raw) as Visit;
    if (algiersDayKey(new Date(visit.startedAt)) !== algiersDayKey(new Date()) ||
        visit.day !== day || (clientId != null && visit.clientId !== clientId)) return null;
    return visit;
  } catch {
    return null;
  }
}

export function recordVisitDocument(day: string, clientId: string | null | undefined) {
  if (!clientId) return;
  const visit = currentCustomerVisit(day, clientId);
  if (visit) saveVisit({ ...visit, hasDocument: true });
}

export function endCustomerVisit() {
  try {
    sessionStorage.removeItem(VISIT_KEY);
  } catch { /* storage is unavailable */ }
}

function markerKey(vanId: string, day: string) {
  return `dili-no-sale-visits:${vanId}:${day}`;
}

export function localNoSaleIds(vanId: string, day: string): string[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(markerKey(vanId, day)) ?? "[]");
    return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function markNoSaleVisit(vanId: string, clientId: string, date: Date) {
  const day = algiersDayKey(date);
  try {
    sessionStorage.setItem(markerKey(vanId, day), JSON.stringify([...new Set([...localNoSaleIds(vanId, day), clientId])]));
  } catch { /* the visit is already stored on the server */ }
}
