self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    payload = null;
  }
  const locale = ["ar", "fr", "en"].includes(payload?.locale) ? payload.locale : "fr";
  event.waitUntil(self.registration.showNotification("Golden Wafer Group", {
    body: typeof payload?.body === "string" ? payload.body : "Nouvelle notification",
    tag: typeof payload?.key === "string" ? payload.key : "golden-wafer-admin",
    data: { locale },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requestedLocale = event.notification.data?.locale;
  const locale = ["ar", "fr", "en"].includes(requestedLocale) ? requestedLocale : "fr";
  const destination = new URL(`/${locale}/dashboard?notifications=open`, self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const target = windows.find((client) => new URL(client.url).origin === self.location.origin && client.visibilityState === "visible");
    if (target) {
      target.postMessage({ type: "GOLDEN_WAFER_ADMIN_PUSH" });
      await target.focus();
    } else {
      await self.clients.openWindow(destination.href);
    }
  })());
});
