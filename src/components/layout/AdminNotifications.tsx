"use client";

import { Bell } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { useDataVersion } from "@/lib/data-sync";
import { PushNotifications } from "@capacitor/push-notifications";
import { adminPushEnabled, enableAdminPush, saveAdminPushToken, supportsAdminPush } from "@/lib/notifications/device";
import { enableWebPush, prepareWebPush, webPushAvailability } from "@/lib/notifications/web-device";
import { dzMoney } from "@/lib/format";

type Alert = {
  key: string;
  kind: string;
  href: string;
  details: Record<string, string | number | null>;
  occurredAt: string;
  read: boolean;
};

type DesktopNotifications = {
  showAdminNotification?: (body: string) => Promise<boolean>;
  onAdminNotificationClicked?: (callback: () => void) => () => void;
};

function desktopBridge() {
  return (window as Window & { distribuili?: DesktopNotifications }).distribuili;
}

function alertCopy(row: Alert) {
  const money = ["total", "paid", "due", "balance", "previousTotal", "difference", "collected"];
  const values = Object.fromEntries(Object.entries(row.details).map(([name, value]) => [
    name, typeof value === "number" && money.includes(name) ? dzMoney(value) : value ?? "—",
  ]));
  return { values, kind: row.kind === "sale" && row.details.offList ? "offListSale" : row.kind };
}

export function AdminNotifications() {
  const t = useTranslations("adminNotifications");
  const locale = useLocale();
  const version = useDataVersion();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Alert[]>([]);
  const [failed, setFailed] = useState(false);
  const [unread, setUnread] = useState(0);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [push, setPush] = useState(false);
  const [pushError, setPushError] = useState(false);
  const [android, setAndroid] = useState(false);
  const [web, setWeb] = useState<Awaited<ReturnType<typeof prepareWebPush>>>(null);
  const [installWeb, setInstallWeb] = useState(false);
  const [enablingWeb, setEnablingWeb] = useState(false);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => desktopBridge()?.onAdminNotificationClicked?.(() => setOpen(true)), []);

  useEffect(() => {
    if (!supportsAdminPush()) return;
    setAndroid(true);
    const listeners = [
      PushNotifications.addListener("registration", ({ value }) => {
        void saveAdminPushToken(value, locale).then(() => setPush(true)).catch(() => setPushError(true));
      }),
      PushNotifications.addListener("registrationError", () => setPushError(true)),
      PushNotifications.addListener("pushNotificationActionPerformed", () => setOpen(true)),
    ];
    if (adminPushEnabled()) {
      void Promise.all(listeners).then(() => enableAdminPush(false)).catch(() => setPushError(true));
    }
    return () => { void Promise.all(listeners).then((items) => Promise.all(items.map((item) => item.remove()))); };
  }, [locale]);


  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("notifications") === "open") {
      setOpen(true);
      const url = new URL(window.location.href);
      url.searchParams.delete("notifications");
      window.history.replaceState(window.history.state, "", url);
    }
    if (!("serviceWorker" in navigator)) return;
    const onPushClick = (event: MessageEvent) => {
      if (event.data?.type === "GOLDEN_WAFER_ADMIN_PUSH") setOpen(true);
    };
    navigator.serviceWorker.addEventListener("message", onPushClick);
    return () => navigator.serviceWorker.removeEventListener("message", onPushClick);
  }, []);

  useEffect(() => {
    if (!open) return;
    const availability = webPushAvailability();
    setInstallWeb(availability === "install");
    if (availability !== "supported") return;
    let active = true;
    void prepareWebPush().then((setup) => {
      if (active) setWeb(setup);
    }).catch(() => { if (active) setPushError(true); });
    return () => { active = false; };
  }, [open]);

  async function activateWebPush() {
    if (!web || enablingWeb) return;
    setEnablingWeb(true);
    setPushError(false);
    try {
      const subscription = await enableWebPush(web, locale);
      setWeb({ ...web, subscription, registered: true });
    } catch {
      setPushError(true);
    } finally {
      setEnablingWeb(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch("/api/notifications", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("notifications");
        const data: { rows: Alert[]; unread: number; next: string | null } = await response.json();
        setRows((current) => {
          const fresh = new Set(data.rows.map(({ key }) => key));
          const tail = current.length > 40 ? current.filter(({ key }) => !fresh.has(key)) : [];
          return [...data.rows, ...tail];
        });
        const desktop = desktopBridge();
        if (desktop?.showAdminNotification) {
          if (seen.current) {
            for (const row of [...data.rows].reverse()) {
              if (row.read || seen.current.has(row.key)) continue;
              const { kind, values } = alertCopy(row);
              void desktop.showAdminNotification(t(kind, values)).catch(() => {});
            }
          }
          seen.current = new Set(data.rows.map(({ key }) => key));
        }
        setUnread(data.unread);
        setNext((previous) => previous === undefined ? data.next : previous);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [open, version, t]);

  async function view(row: Alert) {
    const response = await fetch("/api/notifications", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: row.key }),
    }).catch(() => null);
    if (response?.ok) setRows((current) => current.map((item) => item.key === row.key ? { ...item, read: true } : item));
    window.location.assign(`/${locale}${row.href}`);
  }

  async function loadMore() {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await fetch(`/api/notifications?${new URLSearchParams({ before: next })}`, { cache: "no-store" });
      if (!response.ok) throw new Error("notifications");
      const data: { rows: Alert[]; unread: number; next: string | null } = await response.json();
      setRows((current) => {
        const known = new Set(current.map(({ key }) => key));
        return [...current, ...data.rows.filter(({ key }) => !known.has(key))];
      });
      setNext(data.next);
      setUnread(data.unread);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }

  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={t("title")} className="relative inline-flex size-9 items-center justify-center rounded-lg">
      <Bell size={19} />
      {unread > 0 && <span className="absolute -end-1 -top-1 rounded-full bg-red-600 px-1.5 text-xs text-white">{unread}</span>}
    </button>
    <Modal open={open} onClose={() => setOpen(false)} title={t("title")} width="lg">
      {android && !push && <button type="button" className="mb-3 underline" onClick={() => {
        setPushError(false);
        void enableAdminPush(true).then((allowed) => setPushError(!allowed)).catch(() => setPushError(true));
      }}>{t("enablePush")}</button>}
      {web && !web.registered && <button type="button" disabled={enablingWeb} className="mb-3 underline" onClick={() => void activateWebPush()}>{t("enableWebPush")}</button>}
      {web?.registered && <p className="mb-3 text-sm">{t("webPushEnabled")}</p>}
      {installWeb && <p className="mb-3 text-sm">{t("webPushInstall")}</p>}
      {pushError && <p role="alert">{t(android ? "pushFailed" : "webPushFailed")}</p>}
      {failed && <p role="alert">{t("failed")}</p>}
      {!failed && rows.length === 0 && <p>{t("empty")}</p>}
      <ul className="divide-y divide-(--border-default)">
        {rows.map((row) => {
          const { kind, values } = alertCopy(row);
          return <li key={row.key}>
            <button type="button" onClick={() => void view(row)} className="w-full px-3 py-3 text-start">
              <span className={row.read ? "" : "font-bold"}>{t(kind, values)}</span>
              <time className="block text-xs opacity-70" dateTime={row.occurredAt}>
                {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Algiers" }).format(new Date(row.occurredAt))}
              </time>
            </button>
          </li>;
        })}
      </ul>
      {next && <button type="button" disabled={loadingMore} className="mt-3 underline" onClick={() => void loadMore()}>{t("more")}</button>}
    </Modal>
  </>;
}
