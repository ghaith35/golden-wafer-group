/// Client proximity buckets — pure, offline (straight-line distance from the
/// phone's own GPS fix, no network). Shared by the GPS map and client cards.
export type Proximity = "near" | "mid" | "far" | "none";
export type ClientMapColor = Proximity | "visited" | "sold";

/// ≤ 15 m → green · ≤ 50 m → orange · beyond 50 m → red · no GPS → neutral.
export const NEAR_M = 15;
export const MID_M = 50;

export function proximityOf(distM: number | null | undefined, nearM = NEAR_M, midM = MID_M): Proximity {
  if (distM == null || !Number.isFinite(distM)) return "none";
  return distM <= nearM ? "near" : distM <= midM ? "mid" : "far";
}

export const PROX_HEX: Record<ClientMapColor, string> = {
  visited: "#1d4ed8",
  sold: "#1e3a8a",
  near: "#10b981",
  mid: "#f59e0b",
  far: "#ef4444",
  none: "#9ca3af",
};

/// Card tint (border + soft background) per bucket.
export const PROX_CARD: Record<ClientMapColor, string> = {
  visited: "border-[#1d4ed8] bg-[#dbeafe] dark:border-[#60a5fa] dark:bg-[#172554]",
  sold: "border-[#1e40af] bg-[#bfdbfe] dark:border-[#93c5fd] dark:bg-[#1e3a8a]",
  near: "border-emerald-500/60 bg-emerald-500/10",
  mid: "border-amber-500/60 bg-amber-500/10",
  far: "border-red-500/60 bg-red-500/10",
  none: "border-(--border-default) bg-(--bg-overlay)",
};
