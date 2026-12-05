"use client";

import { ticketLogoAsset } from "@/lib/brand/ticket-logos";
import { TICKET_HERO, TICKET_HERO_RATIO } from "@/lib/brand/ticketHero";

export function TicketLogoImage({ logo, name }: { logo?: string | null; name: string }) {
  const asset = ticketLogoAsset(logo);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={asset ?? TICKET_HERO}
      alt={name}
      width={asset ? undefined : 560}
      height={asset ? undefined : Math.round(560 / TICKET_HERO_RATIO)}
      className="mx-auto block h-auto"
      style={{ width: "74%", maxHeight: asset ? "48mm" : undefined, objectFit: "contain" }}
      onError={(event) => {
        if (event.currentTarget.getAttribute("src") !== TICKET_HERO) event.currentTarget.src = TICKET_HERO;
      }}
    />
  );
}
