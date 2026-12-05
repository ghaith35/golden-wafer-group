"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { algiersDayKey } from "@/lib/tournees/days";
import { currentServerOrigin, getOutbox, getVanSnapshot, goPage, serverUnreachable } from "@/lib/sync/client";
import { beginCustomerVisit, currentCustomerVisit, endCustomerVisit, localNoSaleIds } from "./visit-session";
import { visitReasons } from "./visit-rules";

export type CustomerVisits = {
  vanId: string;
  noSaleIds: string[];
  soldIds: string[];
  visitDayAt: number;
  noSaleVisitReasons: string;
};

export function startCustomerVisit(locale: string, day: string, clientId: string, fromShortcut = false) {
  const listHref = window.location.pathname + window.location.search;
  const clientHref = fromShortcut ? listHref : `/${locale}/livreur/${day}/client/${encodeURIComponent(clientId)}`;
  return beginCustomerVisit({ clientId, day, listHref, clientHref });
}

export function openCustomerVisit(router: { push: (href: string) => void }, locale: string, day: string, clientId: string, action?: "vente" | "commande") {
  const visit = startCustomerVisit(locale, day, clientId, action !== undefined);
  const href = action ? `/${locale}/livreur/${day}/${action}?client=${encodeURIComponent(clientId)}` : visit.clientHref;
  goPage(router, href);
}

export function useCustomerVisits(day: string, { vanId, noSaleIds, soldIds, visitDayAt, noSaleVisitReasons }: CustomerVisits) {
  const pathname = usePathname();
  const visitDay = day.split("-").map((part) => part.padStart(2, "0")).join("-");
  const [localVisits, setLocalVisits] = useState<string[]>([]);
  const [localSold, setLocalSold] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      const origin = currentServerOrigin();
      void Promise.all([getVanSnapshot(), getOutbox()]).then(([snapshot, ops]) => {
        if (!active) return;
        const synced = snapshot?.noSaleVisits;
        setLocalSold(ops.flatMap((op) =>
          op.kind === "ticket" && !op.permanent && (!op.server || !origin || op.server === origin)
          && op.payload.locationId === vanId && algiersDayKey(new Date(op.ts)) === visitDay
          && typeof op.payload.clientId === "string" ? [op.payload.clientId] : []
        ));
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
  const soldClients = new Set([...soldIds, ...localSold]);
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
  }, [day, pathname]);

  function closeReturningVisit() {
    endCustomerVisit();
    setReturningVisit(null);
    setLocalVisits((ids) => [...ids, ...localNoSaleIds(vanId, visitDay)]);
  }

  return { visitedClients, soldClients, returningVisit, setReturningVisit, closeReturningVisit, reasons: visitReasons(offlineReasons ?? noSaleVisitReasons) };
}
