"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Switch } from "@/components/ui/Toggle";
import { notificationGroups, type NotificationKind } from "@/lib/notifications/kinds";

export function NotificationSettings({ initialMuted }: { initialMuted: string[] }) {
  const t = useTranslations("notificationSettings");
  const [muted, setMuted] = useState(() => new Set(initialMuted));
  const [pending, setPending] = useState<Partial<Record<NotificationKind, boolean>>>({});
  const [failed, setFailed] = useState<Partial<Record<NotificationKind, boolean>>>({});

  async function save(kind: NotificationKind, enabled: boolean) {
    setPending((state) => ({ ...state, [kind]: true }));
    setFailed((state) => ({ ...state, [kind]: false }));
    try {
      const response = await fetch("/api/notifications/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, enabled }),
      });
      if (!response.ok) throw new Error("notification_preference");
      setMuted((current) => {
        const next = new Set(current);
        if (enabled) next.delete(kind);
        else next.add(kind);
        return next;
      });
    } catch {
      setFailed((state) => ({ ...state, [kind]: true }));
    } finally {
      setPending((state) => ({ ...state, [kind]: false }));
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-extrabold text-(--text-primary)">{t("title")}</h2>
        <p className="mt-1 text-sm text-(--text-secondary)">{t("description")}</p>
      </div>
      {Object.entries(notificationGroups).map(([group, kinds]) => (
        <section key={group} className="overflow-hidden rounded-xl border border-(--border-default) bg-(--bg-overlay)">
          <h3 className="border-b border-(--border-default) px-4 py-3 text-sm font-extrabold">{t(`groups.${group}`)}</h3>
          <ul className="divide-y divide-(--border-default)">
            {kinds.map((kind) => {
              const label = t(`kinds.${kind}`);
              return (
                <li key={kind} className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
                  <div>
                    <span className="text-sm font-medium">{label}</span>
                    {failed[kind] && <p role="alert" className="text-xs text-red-500">{t("saveFailed")}</p>}
                  </div>
                  <Switch label={label} checked={!muted.has(kind)} disabled={pending[kind]} onChange={(enabled) => void save(kind, enabled)} />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
