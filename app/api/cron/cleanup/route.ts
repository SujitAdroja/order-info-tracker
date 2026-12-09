import { connection } from "next/server";
import { runDailyCleanup } from "@/lib/cleanup";
import { cronAuthorized, unauthorized } from "@/lib/cron";

/** Daily: purge raw email content, expire codes, recompute deadlines. */
export async function GET(request: Request) {
  await connection(); // request time only: the build must not read settings
  if (!cronAuthorized(request)) return unauthorized();
  const result = await runDailyCleanup();
  return Response.json({ ok: true, ...result });
}
