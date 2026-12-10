"use client";

import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";

const tokenKey = "gw-admin-fcm-token";
const enabledKey = "gw-admin-fcm-enabled";

export function supportsAdminPush() {
  return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("PushNotifications");
}

export function adminPushEnabled() {
  return localStorage.getItem(enabledKey) === "1";
}

export async function enableAdminPush(prompt: boolean) {
  const permission = prompt ? await PushNotifications.requestPermissions() : await PushNotifications.checkPermissions();
  if (permission.receive !== "granted") return false;
  await PushNotifications.register();
  return true;
}

export async function saveAdminPushToken(token: string, locale: string) {
  const previous = localStorage.getItem(tokenKey);
  if (previous && previous !== token) await removeAdminPushToken();
  const response = await fetch("/api/notifications/device", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, locale }),
  });
  if (!response.ok) throw new Error("push_registration");
  localStorage.setItem(tokenKey, token);
  localStorage.setItem(enabledKey, "1");
}

export async function removeAdminPushToken() {
  const token = localStorage.getItem(tokenKey);
  if (!token) return;
  const response = await fetch("/api/notifications/device", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    signal: AbortSignal.timeout(2500),
  }).catch(() => null);
  if (response?.ok) localStorage.removeItem(tokenKey);
}

export async function disableAdminPush() {
  try {
    if (supportsAdminPush()) await PushNotifications.unregister();
  } finally {
    try { await removeAdminPushToken(); } catch { /* logout still clears the session */ }
    localStorage.removeItem(enabledKey);
  }
}
