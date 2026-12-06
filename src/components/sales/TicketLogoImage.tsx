"use client";

import { imageAsset } from "@/lib/tickets/design";
import { TICKET_HERO, TICKET_HERO_RATIO } from "@/lib/brand/ticketHero";

export function TicketLogoImage({
  logo,
  name,
  size,
  align,
}: {
  logo?: string | null;
  name: string;
  size?: number;
  align?: "left" | "center" | "right";
}) {
  const asset = imageAsset(logo);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={asset ?? TICKET_HERO}
      alt={name}
      width={asset ? undefined : 560}
      height={asset ? undefined : Math.round(560 / TICKET_HERO_RATIO)}
      className="mx-auto block h-auto"
      style={{
        width: `${size ?? 74}%`,
        marginLeft: align === "left" ? 0 : "auto",
        marginRight: align === "right" ? 0 : "auto",
        maxHeight: asset ? "48mm" : undefined,
        objectFit: "contain",
      }}
      onError={(event) => {
        if (event.currentTarget.getAttribute("src") !== TICKET_HERO) event.currentTarget.src = TICKET_HERO;
      }}
    />
  );
}
