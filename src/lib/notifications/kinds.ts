export const notificationGroups = {
  sales: ["salePaid", "saleWithDebt", "offListSale", "offListSaleWithDebt", "order", "delivered", "edited", "cancelled", "returned"],
  routes: ["tourStarted", "tourLate", "tourEnded", "tourAutoClosed", "visited", "clientClosed", "noSale"],
  cash: ["debtPaid", "debtCleared", "cashDeclared", "cashReceived"],
  stock: ["stockRequested", "transferReceived", "lowStock"],
  sync: ["syncFailed"],
} as const;

export type NotificationKind = typeof notificationGroups[keyof typeof notificationGroups][number];
export const notificationKinds = Object.values(notificationGroups).flat();

function saleNotificationKind(details: { offList?: unknown; due?: unknown }): NotificationKind {
  const withDebt = typeof details.due === "number" && details.due > 0;
  if (details.offList === true) return withDebt ? "offListSaleWithDebt" : "offListSale";
  return withDebt ? "saleWithDebt" : "salePaid";
}

export function resolveNotificationKind(kind: string, details: unknown): string {
  if (kind !== "sale") return kind;
  return saleNotificationKind(details && typeof details === "object" ? details : {});
}
