import type { OrderGroupSummary } from "./order-groups";

export function orderGroupDestinations(summary: OrderGroupSummary) {
  const destinations = new Map<string, {
    key: string;
    name: string | null;
    orders: OrderGroupSummary["orders"];
    quantities: Map<string, number>;
  }>();
  for (const order of summary.orders) {
    const key = order.locationId ? `id:${order.locationId}` : `name:${order.location ?? ""}`;
    let destination = destinations.get(key);
    if (!destination) {
      destination = { key, name: order.location, orders: [], quantities: new Map() };
      destinations.set(key, destination);
    }
    destination.orders.push(order);
    for (const item of order.items) {
      const previous = destination.quantities.get(item.productId) ?? 0;
      destination.quantities.set(item.productId, Math.round((previous + item.quantity) * 1000) / 1000);
    }
  }
  return [...destinations.values()];
}
