"use server";

import { after } from "next/server";
import { refresh } from "next/cache";
import { z } from "zod";
import { IMPORT_PERIODS } from "@/lib/db/schema";
import { disconnect } from "@/lib/email-connections/connections";
import {
  cancelImport,
  latestImport,
  runImportStep,
  startImport,
  type ImportView,
} from "@/lib/email-connections/import";
import {
  setSyncEnabled,
  startSyncNow,
  syncView,
  type SyncView,
} from "@/lib/email-connections/sync";
import { getCurrentUser } from "@/lib/session";

export type ConnectionActionResult =
  { ok: true } | { ok: false; error: string };

/** Settings → Connected email → Disconnect. Imported orders stay. */
export async function disconnectGmailAction(): Promise<ConnectionActionResult> {
  const user = await getCurrentUser();
  const done = await disconnect(user.id);
  if (!done) return { ok: false, error: "No Gmail account is connected." };
  refresh();
  return { ok: true };
}

const startSchema = z.object({
  period: z.enum(IMPORT_PERIODS),
  // The page sends this only from the "Start import" confirmation.
  confirmed: z.literal(true),
});

/** Settings → Connected email → Start import (after the user confirms). */
export async function startImportAction(
  input: unknown,
): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  const user = await getCurrentUser();
  const parsed = startSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: "Please choose a period and confirm." };
  const res = await startImport(user.id, parsed.data.period, true);
  if (!res.ok) {
    return {
      ok: false,
      error:
        res.error === "already_running"
          ? "Gmail is busy with an import or a check for new emails. Try again in a minute."
          : "Connect Gmail first.",
    };
  }
  // First batch right away, after the response (the cron and the open
  // progress page carry on from there).
  after(() => runImportStep(res.jobId));
  refresh();
  return { ok: true, jobId: res.jobId };
}

/**
 * The progress page asks every few seconds. It reads the import, and if it's
 * active with no batch running, starts the next one in the background.
 */
export async function importProgressAction(
  jobId: string,
): Promise<ImportView | null> {
  const user = await getCurrentUser();
  if (!z.uuid().safeParse(jobId).success) return null;
  const view = await latestImport(user.id, jobId);
  if (view && (view.status === "queued" || view.status === "running")) {
    after(() => runImportStep(jobId));
  }
  return view;
}

export async function cancelImportAction(
  jobId: string,
): Promise<ConnectionActionResult> {
  const user = await getCurrentUser();
  if (!z.uuid().safeParse(jobId).success)
    return { ok: false, error: "Import not found." };
  const done = await cancelImport(user.id, jobId);
  if (!done) return { ok: false, error: "This import already finished." };
  refresh();
  return { ok: true };
}

/** Settings → Connected email → "Automatically check Gmail…" switch. */
export async function setSyncAction(
  enabled: unknown,
): Promise<ConnectionActionResult> {
  const user = await getCurrentUser();
  if (typeof enabled !== "boolean")
    return { ok: false, error: "Something went wrong." };
  const res = await setSyncEnabled(user.id, enabled);
  if (!res.ok) return { ok: false, error: "Connect Gmail first." };
  refresh();
  return { ok: true };
}

/** "Sync now": one check right away, run after the response. */
export async function syncNowAction(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const user = await getCurrentUser();
  const res = await startSyncNow(user.id);
  if (!res.ok) {
    return {
      ok: false,
      error:
        res.error === "too_soon"
          ? "Checked less than a minute ago. Try again shortly."
          : res.error === "busy"
            ? "Gmail is busy with an import or a check. Try again in a minute."
            : "Connect Gmail first.",
    };
  }
  after(() => runImportStep(res.jobId));
  return { ok: true };
}

/** Polled while a check runs; keeps it moving like the import page does. */
export async function syncStatusAction(): Promise<SyncView | null> {
  const user = await getCurrentUser();
  const view = await syncView(user.id);
  if (view?.runningJobId) after(() => runImportStep(view.runningJobId!));
  return view;
}
