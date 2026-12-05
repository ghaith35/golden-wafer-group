"use client";

import { Check, MapPin } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

export function ClientVisitBadge({ sold }: { sold: boolean }) {
  const visits = useTranslations("noSaleVisit");
  const stats = useTranslations("vanStatistics.stop");
  const label = sold ? stats("sold") : visits("visited");
  const Icon = sold ? Check : MapPin;
  return (
    <span role="img" aria-label={label} title={label} data-testid={sold ? "sold-client-badge" : "no-sale-visit-badge"}
      className={cn("ms-1.5 inline-grid size-7 shrink-0 place-items-center rounded-full text-white shadow-sm ring-2 ring-[#bfdbfe]",
        sold ? "bg-[#1e3a8a]" : "bg-[#1d4ed8]")}>
      <Icon size={16} strokeWidth={sold ? 3 : 2.5} aria-hidden="true" />
    </span>
  );
}
