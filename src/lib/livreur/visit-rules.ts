import { haversineM, type LatLng } from "@/lib/geo-math";

export const VISIT_RANGE_METERS = 50;

export function visitReasons(value: string | undefined): string[] {
  return [...new Set((value ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
}

export function visitWithinRange(phone: LatLng | null, customer: LatLng | null): boolean {
  if (!phone || !customer) return false;
  for (const { lat, lng } of [phone, customer]) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  }
  return haversineM(phone.lat, phone.lng, customer.lat, customer.lng) <= VISIT_RANGE_METERS;
}
