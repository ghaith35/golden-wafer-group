"use client";

import { ArrowLeft, Bell, ChevronRight } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { useDataVersion } from "@/lib/data-sync";
import { PushNotifications } from "@capacitor/push-notifications";
import { adminPushEnabled, disableAdminPush, enableAdminPush, saveAdminPushToken, supportsAdminPush } from "@/lib/notifications/device";
import { disableWebPush, enableWebPush, prepareWebPush, webPushAvailability } from "@/lib/notifications/web-device";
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

type Inbox = { rows: Alert[]; unread: number; next: string | null };

export function AdminNotifications() {
  const t = useTranslations("adminNotifications");
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();
  const version = useDataVersion();
  const inboxPath = `/${locale}/notifications`;
  const inboxLink = pathname && pathname !== inboxPath
    ? `${inboxPath}?${new URLSearchParams({ from: pathname })}`
    : inboxPath;
  const root = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<string> | null>(null);
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [android, setAndroid] = useState(false);
  const [nativeEnabled, setNativeEnabled] = useState(false);
  const [web, setWeb] = useState<Awaited<ReturnType<typeof prepareWebPush>>>(null);
  const [availability, setAvailability] = useState<"loading" | "install" | "unsupported" | "unavailable" | "ready">("loading");
  const [busy, setBusy] = useState(false);
  const [pushError, setPushError] = useState(false);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    const navigate = () => {
      setOpen(false);
      router.push(inboxPath);
    };
    const offDesktop = desktopBridge()?.onAdminNotificationClicked?.(navigate);
    const onPushClick = (event: MessageEvent) => {
      if (event.data?.type === "GOLDEN_WAFER_ADMIN_PUSH") navigate();
    };
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", onPushClick);
    if (new URLSearchParams(window.location.search).get("notifications") === "open") router.replace(inboxPath);
    const native = supportsAdminPush();
    setAndroid(native);
    const listeners = native ? [
      PushNotifications.addListener("registration", ({ value }) => {
        void saveAdminPushToken(value, locale).then(() => setNativeEnabled(true)).catch(() => setPushError(true)).finally(() => setBusy(false));
      }),
      PushNotifications.addListener("registrationError", () => { setPushError(true); setBusy(false); }),
      PushNotifications.addListener("pushNotificationActionPerformed", navigate),
    ] : [];
    if (native && adminPushEnabled()) {
      setNativeEnabled(true);
      void Promise.all(listeners).then(() => enableAdminPush(false)).then(setNativeEnabled).catch(() => setPushError(true));
    }
    return () => {
      offDesktop?.();
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("message", onPushClick);
      void Promise.all(listeners).then((items) => Promise.all(items.map((item) => item.remove()))).catch(() => {});
    };
  }, [inboxPath, locale, router]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    const support = webPushAvailability();
    let active = true;
    if (!android) {
      setAvailability(support === "supported" ? "loading" : support);
      if (support === "supported") {
        setDenied(Notification.permission === "denied");
        void prepareWebPush().then((setup) => {
          if (!active) return;
          setWeb(setup);
          setAvailability(setup ? "ready" : "unavailable");
        }).catch(() => {
          if (active) setAvailability("unavailable");
        });
      }
    }
    return () => {
      active = false;
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [android, open]);

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch("/api/notifications", { cache: "no-store", signal: controller.signal });
        if (!response.ok) return;
        const data: Inbox = await response.json();
        const desktop = desktopBridge();
        if (desktop?.showAdminNotification && seen.current) {
          for (const row of [...data.rows].reverse()) {
            if (row.read || seen.current.has(row.key)) continue;
            const { kind, values } = alertCopy(row);
            void desktop.showAdminNotification(t(kind, values)).catch(() => {});
          }
        }
        seen.current = new Set(data.rows.map(({ key }) => key));
        setUnread(data.unread);
      } catch {
        // The next poll refreshes the badge when the server is reachable.
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [pathname, t, version]);

  const activated = android ? nativeEnabled : Boolean(web?.registered);
  async function togglePush() {
    if (busy) return;
    setBusy(true);
    setPushError(false);
    try {
      if (android) {
        if (activated) {
          await disableAdminPush();
          setNativeEnabled(false);
        } else if (await enableAdminPush(true)) {
          return; // The registration listener updates the device and button.
        } else {
          setPushError(true);
        }
      } else if (web) {
        if (activated) {
          await disableWebPush();
          setWeb({ ...web, registered: false, subscription: null });
        } else {
          const subscription = await enableWebPush(web, locale);
          setWeb({ ...web, registered: true, subscription });
        }
      }
    } catch {
      if (!android && "Notification" in window) setDenied(Notification.permission === "denied");
      setPushError(true);
    } finally {
      setBusy(false);
    }
  }

  return <div className="relative shrink-0 print:hidden" ref={root}>
    <button type="button" onClick={() => setOpen((value) => !value)} aria-label={t("title")} aria-expanded={open}
      aria-controls="admin-notifications-menu" className="relative grid size-11 shrink-0 place-items-center rounded-xl hover:bg-(--bg-sunken)">
      <Bell size={20} aria-hidden />
      {unread > 0 && <span className="absolute end-0.5 top-0.5 rounded-full bg-red-600 px-1.5 text-[10px] font-bold leading-4 text-white" aria-hidden>
        {unread > 99 ? "99+" : unread}
      </span>}
    </button>
    {open && <div id="admin-notifications-menu" className="fixed inset-x-3 top-[calc(60px+env(safe-area-inset-top))] z-40 space-y-2 rounded-2xl border border-(--border-default) bg-(--bg-overlay) p-2 shadow-xl sm:absolute sm:inset-x-auto sm:end-0 sm:top-full sm:mt-2 sm:w-72">
      <Button type="button" variant={activated ? "secondary" : "primary"} aria-pressed={activated} disabled={busy || (!android && (availability !== "ready" || (denied && !activated)))}
        className="w-full gap-2" onClick={() => void togglePush()}>
        <span className="size-2 shrink-0 rounded-full bg-current" aria-hidden />
        {t(activated ? "disablePush" : "enableWebPush")}
      </Button>
      {!android && availability !== "ready" && <p className="px-2 text-xs leading-relaxed text-(--text-secondary)">
        {t(availability === "install" ? "webPushInstall" : availability === "loading" ? "pushLoading" : availability === "unavailable" ? "pushUnavailable" : "pushUnsupported")}
      </p>}
      {denied && <p className="px-2 text-xs leading-relaxed text-(--text-secondary)">{t("pushBlocked")}</p>}
      {pushError && <p role="alert" className="px-2 text-xs text-red-600">{t(android ? "pushFailed" : "webPushFailed")}</p>}
      <Link href={inboxLink} onClick={() => setOpen(false)} className="flex min-h-11 items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm font-semibold hover:bg-(--bg-sunken)">
        {t("openInbox")}
        <ChevronRight size={16} className="rtl:rotate-180" aria-hidden />
      </Link>
    </div>}
  </div>;
}

export function AdminNotificationInbox({ backHref }: { backHref: string }) {
  const t = useTranslations("adminNotifications");
  const locale = useLocale();
  const router = useRouter();
  const version = useDataVersion();
  const [rows, setRows] = useState<Alert[]>([]);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch("/api/notifications", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("notifications");
        const data: Inbox = await response.json();
        setRows((current) => {
          const fresh = new Set(data.rows.map(({ key }) => key));
          const tail = current.length > 40 ? current.filter(({ key }) => !fresh.has(key)) : [];
          return [...data.rows, ...tail];
        });
        setNext((previous) => previous === undefined ? data.next : previous);
        setLoaded(true);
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
  }, [version]);

  async function view(row: Alert) {
    if (!row.read) {
      await fetch("/api/notifications", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: row.key }),
      }).catch(() => null);
    }
    router.push(`/${locale}${row.href}`);
  }

  async function loadMore() {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await fetch(`/api/notifications?${new URLSearchParams({ before: next })}`, { cache: "no-store" });
      if (!response.ok) throw new Error("notifications");
      const data: Inbox = await response.json();
      setRows((current) => {
        const known = new Set(current.map(({ key }) => key));
        return [...current, ...data.rows.filter(({ key }) => !known.has(key))];
      });
      setNext(data.next);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }

  return <section className="mx-auto w-full max-w-3xl space-y-4 px-3 py-4 sm:px-6 sm:py-6">
    <div className="flex min-w-0 items-center gap-3">
      <Link href={backHref} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl bg-(--bg-sunken) px-3 text-sm font-semibold">
        <ArrowLeft size={17} className="rtl:rotate-180" aria-hidden />
        {t("back")}
      </Link>
      <h1 className="min-w-0 break-words text-xl font-bold sm:text-2xl">{t("title")}</h1>
    </div>
    {failed && <p role="alert" className="rounded-xl bg-red-500/10 px-4 py-3 text-sm text-red-600">{t("failed")}</p>}
    {!failed && !loaded && <p role="status" className="text-sm text-(--text-secondary)">{t("loadingInbox")}</p>}
    {!failed && loaded && rows.length === 0 && <p className="rounded-xl border border-(--border-default) bg-(--bg-overlay) px-4 py-8 text-center text-sm">{t("empty")}</p>}
    {rows.length > 0 && <ul className="divide-y divide-(--border-default) rounded-2xl border border-(--border-default) bg-(--bg-overlay)">
      {rows.map((row) => {
        const { kind, values } = alertCopy(row);
        return <li key={row.key}>
          <button type="button" onClick={() => void view(row)} className="flex min-h-14 w-full items-start gap-2.5 px-3 py-3.5 text-start hover:bg-(--bg-sunken) sm:px-4">
            <span aria-hidden className={`mt-2 size-2 shrink-0 rounded-full ${row.read ? "opacity-0" : "bg-red-600"}`} />
            <span className="min-w-0 flex-1 break-words text-sm leading-relaxed">
              <span className={row.read ? "" : "font-bold"}>{t(kind, values)}</span>
              <time className="block text-xs text-(--text-secondary)" dateTime={row.occurredAt}>
                {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Algiers" }).format(new Date(row.occurredAt))}
              </time>
            </span>
            <ChevronRight size={16} className="mt-1 shrink-0 opacity-50 rtl:rotate-180" aria-hidden />
          </button>
        </li>;
      })}
    </ul>}
    {next && <Button type="button" variant="secondary" disabled={loadingMore} className="w-full" onClick={() => void loadMore()}>{t("more")}</Button>}
  </section>;
}
