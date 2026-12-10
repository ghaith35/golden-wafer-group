"use client";

import { Capacitor } from "@capacitor/core";

const worker = "/admin-push/sw.js";
const scope = "/admin-push/";
const api = "/api/notifications/web";

export function webPushAvailability() {
  if (!window.isSecureContext || Capacitor.isNativePlatform() || window.distribuili?.isDesktop) return "unsupported";
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (apple && !(navigator as Navigator & { standalone?: boolean }).standalone && !matchMedia("(display-mode: standalone)").matches) {
    return "install";
  }
  return "serviceWorker" in navigator && "Notification" in window &&
    ("PushManager" in window || ("ServiceWorkerRegistration" in window && "pushManager" in ServiceWorkerRegistration.prototype)) ? "supported" : "unsupported";
}

export async function prepareWebPush() {
  const registration = await navigator.serviceWorker.register(worker, { scope });
  if (!registration.active) {
    const pending = registration.installing ?? registration.waiting;
    if (!pending) throw new Error("missing_web_push_worker");
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => finish(new Error("web_push_worker_timeout")), 8000);
      function finish(error?: Error) {
        window.clearTimeout(timeout);
        pending?.removeEventListener("statechange", check);
        if (error) reject(error);
        else resolve();
      }
      function check() {
        if (pending?.state === "activated") finish();
        else if (pending?.state === "redundant" && !registration.active) finish(new Error("web_push_worker_redundant"));
      }
      pending.addEventListener("statechange", check);
      check();
    });
  }
  const current = await registration.pushManager.getSubscription();
  const response = await fetch(api, { cache: "no-store" });
  if (!response.ok) throw new Error("web_push_unavailable");
  const result: { enabled: boolean; publicKey?: string } = await response.json();
  if (!result.enabled || !result.publicKey) return null;
  let registered = false;
  if (current) {
    const status = await fetch(api, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: current.endpoint }),
    });
    if (!status.ok) throw new Error("web_push_status_failed");
    registered = Boolean((await status.json()).registered);
  }
  const key = Uint8Array.from(atob(result.publicKey.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
  return { registration, applicationServerKey: key, registered, subscription: current };
}

export async function enableWebPush(setup: NonNullable<Awaited<ReturnType<typeof prepareWebPush>>>, locale: string) {
  // Subscribe directly in the click handler to retain the iOS permission gesture.
  const subscription = setup.subscription ?? await setup.registration.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: setup.applicationServerKey,
  });
  const { endpoint, keys } = subscription.toJSON();
  const response = await fetch(api, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint, keys, locale }),
  });
  if (!response.ok) {
    if (!setup.subscription) await subscription.unsubscribe().catch(() => false);
    throw new Error("web_push_registration_failed");
  }
  return subscription;
}

export async function disableWebPush() {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration(scope);
  if (!registration || new URL(registration.scope).pathname !== scope) return;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;
  try {
    await fetch(api, {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint }), signal: AbortSignal.timeout(2500),
    });
  } finally {
    await subscription.unsubscribe();
  }
}
