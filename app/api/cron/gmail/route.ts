import { connection } from "next/server";
import { cronAuthorized, unauthorized } from "@/lib/cron";
import { runActiveJobs } from "@/lib/email-connections/import";
import { scheduleDueSyncs } from "@/lib/email-connections/sync";

/**
 * Every 5–15 min (cron-job.org, separate from reminders): advance Gmail
 * imports and the optional syncs a time-boxed batch each. Safe to call often: a lease stops two
 * batches working on the same import.
 */
export const maxDuration = 60;

export async function GET(request: Request) {
  await connection(); // request time only: the build must not read settings
  if (!cronAuthorized(request)) return unauthorized();
  // Mailboxes with "check automatically" on and due get a sync queued;
  // then imports and syncs each advance a batch.
  const queued = await scheduleDueSyncs();
  const ran = await runActiveJobs();
  return Response.json({ ok: true, queued, ran });
}
