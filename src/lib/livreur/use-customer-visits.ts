"use client";

import { useEffect, useState } from "react";
import { algiersDayKey } from "@/lib/tournees/days";
import { currentServerOrigin, getOutbox, getVanSnapshot, goPage, serverUnreachable } from "@/lib/sync/client";
import { beginCustomerVisit, currentCustomerVisit, endCustomerVisit, localNoSaleIds } from "./visit-session";
import { visitReasons } from "./visit-rules";

export type CustomerVisits = {
  vanId: string;
  noSaleIds: string[];
  visitDayAt: number;
  noSaleVisitReasons: string;
};

export function openCustomerVisit(router: { push: (href: string) => void }, locale: string, day: string, clientId: string) {
  const clientHref = `/${locale}/livreur/${day}/client/${encodeURIComponent(clientId)}`;
  const listHref = window.location.pathname + window.location.search;
  beginCustomerVisit({ clientId, day, listHref, clientHref });
  goPage(router, clientHref);
}

export function useCustomerVisits(day: string, { vanId, noSaleIds, visitDayAt, noSaleVisitReasons }: CustomerVisits) {
  const visitDay = day.split("-").map((part) => part.padStart(2, "0")).join("-");
  const [localVisits, setLocalVisits] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      const origin = currentServerOrigin();
      void Promise.all([getVanSnapshot(), getOutbox()]).then(([snapshot, ops]) => {
        if (!active) return;
        const synced = snapshot?.noSaleVisits;
        const pending = ops.filter((op) => op.kind === "client-no-sale-visit" && !op.permanent &&
          (!op.server || !origin || op.server === origin) && op.payload.locationId === vanId &&
          algiersDayKey(new Date(op.ts)) === visitDay
        ).map((op) => String(op.payload.clientId));
        setLocalVisits([
          ...localNoSaleIds(vanId, visitDay), ...pending,
          ...(synced?.vanId === vanId && synced.day === visitDay ? synced.clientIds : []),
        ]);
      }).catch(() => {});
    };
    refresh();
    window.addEventListener("dili-outbox-changed", refresh);
    return () => {
      active = false;
      window.removeEventListener("dili-outbox-changed", refresh);
    };
  }, [vanId, visitDay]);
  const serverVisits = algiersDayKey(new Date(visitDayAt)) === visitDay ? noSaleIds : [];
  const visitedClients = new Set([...serverVisits, ...localVisits]);
  const [returningVisit, setReturningVisit] = useState<ReturnType<typeof currentCustomerVisit>>(null);
  const [offlineReasons, setOfflineReasons] = useState<string | undefined>();

  useEffect(() => {
    let active = true;
    if (serverUnreachable()) {
      void getVanSnapshot().then((snapshot) => {
        if (active) setOfflineReasons(snapshot?.settings.noSaleVisitReasons);
      }).catch(() => {});
    }
    const visit = currentCustomerVisit(day);
    const href = window.location.pathname + window.location.search;
    if (visit?.listHref === href) {
      if (visit.hasDocument) endCustomerVisit();
      // Browser Back can restore the originating screen as a separate document.
      else setReturningVisit(visit);
    }
    return () => { active = false; };
  }, [day]);

  function closeReturningVisit() {
    endCustomerVisit();
    setReturningVisit(null);
    setLocalVisits((ids) => [...ids, ...localNoSaleIds(vanId, visitDay)]);
  }

  return { visitedClients, returningVisit, setReturningVisit, closeReturningVisit, reasons: visitReasons(offlineReasons ?? noSaleVisitReasons) };
}
