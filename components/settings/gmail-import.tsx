"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  cancelImportAction,
  importProgressAction,
  startImportAction,
} from "@/app/actions/email-connections";
import { OnlineButton } from "@/components/pwa/online-button";
import { Button } from "@/components/ui/button";
import { formatISODate, type ISODate } from "@/lib/dates";
import type { ImportView } from "@/lib/email-connections/import";

type Period = "6_months" | "all";

const POLL_MS = 3000;

/**
 * Settings → Connected email: import past orders. Nothing starts until the
 * user picks a period and confirms; progress survives leaving the page.
 */
export function GmailImport({
  initial,
  sixMonthsFrom,
  today,
}: {
  initial: ImportView | null;
  sixMonthsFrom: ISODate;
  today: ISODate;
}) {
  const [job, setJob] = useState<ImportView | null>(initial);
  const [mode, setMode] = useState<"idle" | "choose" | "confirm">(
    initial ? "idle" : "choose",
  );
  const [skipped, setSkipped] = useState(false);
  const [period, setPeriod] = useState<Period>("6_months");
  const [pending, startTransition] = useTransition();
  const active = job?.status === "queued" || job?.status === "running";

  // While an import runs: ask for progress (which also keeps it moving).
  useEffect(() => {
    if (!active || !job) return;
    let stop = false;
    const tick = async () => {
      const next = await importProgressAction(job.id).catch(() => null);
      if (!stop && next) setJob(next);
    };
    void tick();
    const t = setInterval(tick, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [active, job?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const rangeText =
    period === "6_months"
      ? `from ${formatISODate(sixMonthsFrom)} to today (${formatISODate(today)})`
      : "from all the history your Gmail still has";

  if (active && job) return <Progress job={job} />;

  if (mode === "confirm") {
    return (
      <div className="grid gap-3" data-testid="gmail-import-confirm">
        <p className="font-medium">Import order emails {rangeText}?</p>
        <p className="text-muted-foreground">
          KeepTrack searches this Gmail for order, shipping, return and refund
          emails in that period and reads only those. They&apos;re handled like
          emails you forward: matched to your orders, and anything unclear goes
          to Review. You can cancel at any time.
        </p>
        <div className="flex flex-wrap gap-2">
          <OnlineButton
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const res = await startImportAction({
                  period,
                  confirmed: true,
                });
                if (!res.ok) {
                  toast.error(res.error);
                  return;
                }
                const view = await importProgressAction(res.jobId);
                setJob(view);
                setMode("idle");
              })
            }
          >
            {pending ? "Starting…" : "Start import"}
          </OnlineButton>
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() => setMode("choose")}
          >
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (mode === "choose" && !skipped) {
    return (
      <div className="grid gap-3" data-testid="gmail-import-choose">
        <fieldset className="grid gap-2">
          <legend className="mb-1 font-medium">Import your past orders</legend>
          <PeriodOption
            value="6_months"
            checked={period === "6_months"}
            onChange={setPeriod}
            label="Last 6 months"
            hint={`From ${formatISODate(sixMonthsFrom)} to today. Recommended.`}
          />
          <PeriodOption
            value="all"
            checked={period === "all"}
            onChange={setPeriod}
            label="All available history"
            hint="Everything your Gmail still has. Can take a while; old orders mostly land in History."
          />
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setMode("confirm")}>Continue</Button>
          {!job ? (
            <Button variant="ghost" onClick={() => setSkipped(true)}>
              Skip for now
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setMode("idle")}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {job ? <Summary job={job} /> : null}
      {skipped && !job ? (
        <p className="text-muted-foreground">
          Nothing imported. You can import your past orders any time.
        </p>
      ) : null}
      <Button
        variant="outline"
        className="justify-self-start"
        onClick={() => {
          setSkipped(false);
          setMode("choose");
        }}
      >
        {job ? "Import again" : "Import past orders"}
      </Button>
      {job ? (
        <p className="text-xs text-muted-foreground">
          Importing again skips emails already imported.
        </p>
      ) : null}
    </div>
  );
}

function PeriodOption({
  value,
  checked,
  onChange,
  label,
  hint,
}: {
  value: Period;
  checked: boolean;
  onChange: (p: Period) => void;
  label: string;
  hint: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-checked:border-primary has-checked:bg-primary/5">
      <input
        type="radio"
        name="import-period"
        value={value}
        checked={checked}
        onChange={() => onChange(value)}
        className="mt-1 accent-primary"
      />
      <span className="grid gap-0.5">
        <span className="font-medium">{label}</span>
        {/* Not muted-foreground: it must stay readable on the selected tint. */}
        <span className="text-foreground/80">{hint}</span>
      </span>
    </label>
  );
}

function Progress({ job }: { job: ImportView }) {
  const [pending, startTransition] = useTransition();
  const reading = job.scanDone;
  const total = Math.max(job.scanned, 1);
  const pct = reading ? Math.round((job.processed / total) * 100) : null;
  return (
    <div className="grid gap-3" data-testid="gmail-import-progress">
      <p role="status" aria-live="polite" className="font-medium">
        {reading
          ? `Reading emails: ${job.processed} of ${job.scanned}`
          : `Searching Gmail for order emails… ${job.scanned} found so far`}
      </p>
      <div
        className="h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label="Import progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
      >
        <div
          className={
            pct === null
              ? "h-full w-1/3 animate-pulse rounded-full bg-primary/60"
              : "h-full rounded-full bg-primary transition-[width]"
          }
          style={pct === null ? undefined : { width: `${pct}%` }}
        />
      </div>
      {job.errorSummary === "gmail_busy" ? (
        <p className="text-muted-foreground">
          Gmail asked us to slow down. The import carries on shortly.
        </p>
      ) : null}
      <Counts job={job} />
      <p className="text-xs text-muted-foreground">
        You can leave this page: the import keeps going and you can check back
        here.
      </p>
      <OnlineButton
        variant="outline"
        className="justify-self-start"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const res = await cancelImportAction(job.id);
            if (res.ok) toast.success("Import cancelled.");
            else toast.error(res.error);
          })
        }
      >
        {pending ? "Cancelling…" : "Cancel import"}
      </OnlineButton>
    </div>
  );
}

const ENDED: Record<string, string> = {
  completed: "Import finished.",
  partially_completed:
    "Import finished, but some emails couldn't be read. They're in Review, where you can add them by hand.",
  cancelled: "Import cancelled.",
};

function Summary({ job }: { job: ImportView }) {
  const title =
    job.status === "failed"
      ? job.errorSummary === "access_ended"
        ? "Import stopped: Gmail access ended. Reconnect Gmail, then import again."
        : "Import stopped because something went wrong. Please try again."
      : (ENDED[job.status] ?? "Import finished.");
  return (
    <div className="grid gap-3" data-testid="gmail-import-summary">
      <p className="font-medium" data-testid="gmail-import-status">
        {title}
      </p>
      <Counts job={job} />
      {job.review + job.failed > 0 ? (
        <Link
          href="/dashboard?tab=review"
          className="justify-self-start text-sm font-medium underline underline-offset-4"
        >
          See the {job.review + job.failed} email
          {job.review + job.failed === 1 ? "" : "s"} waiting in Review
        </Link>
      ) : null}
    </div>
  );
}

function Counts({ job }: { job: ImportView }) {
  const rows: [string, number, string][] = [
    ["Emails found", job.scanned, "scanned"],
    ["Orders added", job.created, "created"],
    ["Orders updated", job.updated, "updated"],
    ["Waiting in Review", job.review, "review"],
    ["Skipped (not orders, or imported before)", job.skipped, "skipped"],
    ["Couldn't be read (in Review)", job.failed, "failed"],
  ];
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm sm:max-w-sm">
      {rows.map(([label, n, key]) => (
        <div key={key} className="contents" data-testid={`import-${key}`}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right tabular-nums">{n}</dd>
        </div>
      ))}
    </dl>
  );
}
