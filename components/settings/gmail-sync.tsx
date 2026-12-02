"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  setSyncAction,
  syncNowAction,
  syncStatusAction,
} from "@/app/actions/email-connections";
import { OnlineButton } from "@/components/pwa/online-button";
import type { SyncView } from "@/lib/email-connections/sync";

const POLL_MS = 3000;

/**
 * Settings → Connected email: optional ongoing sync. Off by default and
 * independent of the connection; "Check now" works either way.
 */
export function GmailSync({
  initial,
  timeZone,
}: {
  initial: SyncView;
  timeZone: string;
}) {
  const [view, setView] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [checking, setChecking] = useState(Boolean(initial.runningJobId));

  // While a check runs, follow it (this also keeps it moving).
  useEffect(() => {
    if (!checking) return;
    let stop = false;
    const tick = async () => {
      const next = await syncStatusAction().catch(() => null);
      if (stop || !next) return;
      setView(next);
      if (!next.runningJobId) setChecking(false);
    };
    const t = setInterval(tick, POLL_MS);
    void tick();
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [checking]);

  const toggle = (enabled: boolean) => {
    // Flips at once; put back if saving fails.
    setView((v) => ({ ...v, enabled }));
    startTransition(async () => {
      const res = await setSyncAction(enabled);
      if (!res.ok) {
        setView((v) => ({ ...v, enabled: !enabled }));
        toast.error(res.error);
        return;
      }
      toast.success(
        enabled
          ? "KeepTrack will check Gmail for new order emails."
          : "Automatic checking is off. Gmail stays connected.",
      );
    });
  };

  return (
    <div className="grid gap-4" data-testid="gmail-sync">
      <label className="flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          role="switch"
          aria-checked={view.enabled}
          checked={view.enabled}
          disabled={pending}
          onChange={(e) => toggle(e.target.checked)}
          className="mt-1 size-4 accent-primary"
          data-testid="gmail-sync-switch"
        />
        <span className="grid gap-0.5">
          <span className="font-medium">
            Automatically check Gmail for new order updates
          </span>
          <span className="text-muted-foreground">
            Every 10 minutes or so, KeepTrack looks for new order, shipping,
            return and refund emails and reads only those. Off unless you turn
            it on; turning it off keeps Gmail connected.
          </span>
        </span>
      </label>

      <p
        className="text-muted-foreground"
        role="status"
        aria-live="polite"
        data-testid="gmail-sync-status"
      >
        {checking
          ? "Checking Gmail for new emails…"
          : lastChecked(view, timeZone)}
      </p>

      <OnlineButton
        variant="outline"
        className="justify-self-start"
        disabled={pending || checking}
        onClick={() =>
          startTransition(async () => {
            const res = await syncNowAction();
            if (!res.ok) {
              toast.error(res.error);
              return;
            }
            setChecking(true);
          })
        }
      >
        {checking ? "Checking…" : "Check now"}
      </OnlineButton>
    </div>
  );
}

function lastChecked(v: SyncView, timeZone: string): string {
  if (!v.lastSyncedAt) return "Not checked yet.";
  const when = new Date(v.lastSyncedAt).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  if (v.lastSyncStatus === "import_done")
    return `Last import finished ${when}.`;
  const found = [
    v.lastCreated
      ? `${v.lastCreated} new order${v.lastCreated === 1 ? "" : "s"}`
      : null,
    v.lastUpdated
      ? `${v.lastUpdated} order${v.lastUpdated === 1 ? "" : "s"} updated`
      : null,
    v.lastReview ? `${v.lastReview} in Review` : null,
  ].filter(Boolean);
  const result = found.length ? found.join(", ") : "nothing new";
  const note =
    v.lastSyncStatus === "recovered"
      ? " Gmail had lost track of where we were, so we searched the days since the last check instead."
      : "";
  return `Last checked ${when}: ${result}.${note}`;
}
