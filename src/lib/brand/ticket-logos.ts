export const TICKET_LOGOS = ["default", "wafer-crest", "globe-truck", "wafer-truck", "gold-truck", "truck-shield"] as const;

export function ticketLogoAsset(logo: unknown): string | null {
  const preset = TICKET_LOGOS.find((value) => value === logo);
  return preset && preset !== "default" ? `/icons/tickets/${preset}.jpg` : null;
}
