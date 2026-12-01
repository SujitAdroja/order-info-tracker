import { cronAuthorized, unauthorized } from "@/lib/cron";
import { runActiveImports } from "@/lib/email-connections/import";

/**
 * Every 5–15 min (cron-job.org, separate from reminders): advance Gmail
 * imports a time-boxed batch each. Safe to call often: a lease stops two
 * batches working on the same import.
 */
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  const ran = await runActiveImports();
  return Response.json({ ok: true, ran });
}
