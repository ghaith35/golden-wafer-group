"use client";

import { useEffect, useState } from "react";
import { getOutbox, getVanSnapshot } from "@/lib/sync/client";
import type { OutboxRow } from "@/lib/sync/offline-db";
import { algiersDayKey } from "@/lib/tournees/days";

export type DayStamp = { startedAt: string | null; finishedAt: string | null } | null;
/// idle = tour not started · active = started, not ended · ended = finished.
export type JourneeState = "idle" | "active" | "ended";

/// A journée lasts only through its own calendar day (Algiers): started
/// Sunday at 10:00 it ends with Sunday, even if the driver never closed it.
/// `daySlug` is the URL day `yyyy-m-d`; once that day is past, an open
/// journée counts as ended (the server stamps it 23:59:59 + flags it).
export function isPastDaySlug(daySlug: string | undefined, now = new Date()): boolean {
  const m = daySlug ? /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(daySlug) : null;
  if (!m) return false;
  return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` < algiersDayKey(now);
}

export function journeeState(stamp: DayStamp, pendingStart: boolean, pendingFinish: boolean, dayPast = false): JourneeState {
  const started = Boolean(stamp?.startedAt) || pendingStart;
  const finished = Boolean(stamp?.finishedAt) || pendingFinish || (started && dayPast);
  if (started && finished) return "ended";
  if (started) return "active";
  return "idle";
}

type LocalDay = { shifted: boolean; stamp: DayStamp };

function dayKey(slug?: string) {
  return slug?.split("-").map((part, index) => part.padStart(index ? 2 : 4, "0")).join("-")
    ?? algiersDayKey(new Date());
}

export function queuedDayStamp(rows: OutboxRow[], daySlug?: string, tourId?: string | null): DayStamp {
  const day = dayKey(daySlug);
  let startedAt: string | null = null;
  let finishedAt: string | null = null;
  for (const row of rows) {
    if (row.kind !== "day-start" && row.kind !== "day-finish") continue;
    if (row.permanent || (row.payload.dateIso ?? algiersDayKey(new Date(row.ts))) !== day) continue;
    if (tourId && row.payload.tourneeId !== tourId) continue;
    const at = new Date(row.ts).toISOString();
    if (row.kind === "day-start") {
      startedAt = at;
      finishedAt = null;
    } else {
      finishedAt = at;
    }
  }
  return startedAt || finishedAt ? { startedAt, finishedAt } : null;
}

export function useLocalDay(daySlug?: string, tourId?: string | null): LocalDay {
  const [local, setLocal] = useState<LocalDay>({ shifted: false, stamp: null });
  useEffect(() => {
    let live = true;
    const read = async () => {
      const shifted = !!(window as Window & { __DILI_DAY_SHIFTED?: string }).__DILI_DAY_SHIFTED;
      const rows = await getOutbox().catch(() => []);
      const stamp = queuedDayStamp(rows, daySlug, tourId);
      if (live) setLocal((before) => before.shifted === shifted &&
        before.stamp?.startedAt === stamp?.startedAt && before.stamp?.finishedAt === stamp?.finishedAt
        ? before : { shifted, stamp });
    };
    void read();
    const interval = window.setInterval(read, 1500);
    window.addEventListener("dili-outbox-changed", read);
    return () => {
      live = false;
      window.clearInterval(interval);
      window.removeEventListener("dili-outbox-changed", read);
    };
  }, [daySlug, tourId]);
  return local;
}

export function useJourneeState(stamp: DayStamp, daySlug?: string, tourId?: string | null): JourneeState {
  const local = useLocalDay(daySlug, tourId);
  const server = local.shifted ? null : stamp;
  const started = local.stamp?.startedAt ?? server?.startedAt ?? null;
  const finished = local.stamp?.finishedAt ?? (local.stamp?.startedAt ? null : server?.finishedAt) ?? null;
  return journeeState({ startedAt: started, finishedAt: finished }, false, false, isPastDaySlug(daySlug));
}

export function useSavedDayTours(daySlug: string, enabled: boolean) {
  const [tours, setTours] = useState<NonNullable<Awaited<ReturnType<typeof getVanSnapshot>>>["tournees"]>([]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const key = dayKey(daySlug);
    const refresh = async () => {
      const [snapshot, rows] = await Promise.all([getVanSnapshot(), getOutbox()]);
      const matching = (snapshot?.tournees ?? []).filter((tour) => algiersDayKey(new Date(tour.date)) === key)
        .map((tour) => {
          const queued = queuedDayStamp(rows, daySlug, tour.id);
          return queued ? {
            ...tour,
            startedAt: queued.startedAt ?? tour.startedAt,
            finishedAt: queued.finishedAt,
          } : tour;
        });
      if (live) setTours(matching);
    };
    const read = () => { void refresh().catch(() => {}); };
    read();
    window.addEventListener("dili-outbox-changed", read);
    return () => {
      live = false;
      window.removeEventListener("dili-outbox-changed", read);
    };
  }, [daySlug, enabled]);
  return tours ?? [];
}
