import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { emailConnections, emailSyncJobs } from "@/lib/db/schema";

/**
 * Optional ongoing sync (off by default): while it's on, the Gmail cron
 * checks for new order emails every SYNC_EVERY_MINUTES. Turning it off stops
 * that without disconnecting Gmail; disconnecting turns it off too.
 */

export const SYNC_EVERY_MINUTES = 10;
/** "Sync now" can't be pressed more often than this. */
export const SYNC_NOW_COOLDOWN_SECONDS = 60;

async function activeConnection(userId: string) {
  return getDb().query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.userId, userId),
      isNull(emailConnections.disconnectedAt),
    ),
    columns: { id: true, status: true, syncEnabled: true, lastSyncedAt: true },
  });
}

export async function setSyncEnabled(
  userId: string,
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; error: "not_connected" }> {
  const c = await activeConnection(userId);
  if (!c || c.status !== "connected")
    return { ok: false, error: "not_connected" };
  await getDb()
    .update(emailConnections)
    .set({ syncEnabled: enabled })
    .where(eq(emailConnections.id, c.id));
  if (!enabled) {
    // A sync already queued doesn't start; one running finishes its batch.
    await getDb()
      .update(emailSyncJobs)
      .set({ status: "cancelled", completedAt: new Date() })
      .where(
        and(
          eq(emailSyncJobs.connectionId, c.id),
          eq(emailSyncJobs.jobType, "incremental"),
          eq(emailSyncJobs.status, "queued"),
        ),
      );
  }
  await audit(userId, enabled ? "gmail.sync_on" : "gmail.sync_off");
  return { ok: true };
}

export type SyncNowResult =
  | { ok: true; jobId: string }
  | {
      ok: false;
      error: "not_connected" | "busy" | "too_soon";
      jobId?: string;
    };

/** "Sync now": one check right away (works whether or not sync is on). */
export async function startSyncNow(userId: string): Promise<SyncNowResult> {
  const c = await activeConnection(userId);
  if (!c || c.status !== "connected")
    return { ok: false, error: "not_connected" };
  const recent = await getDb().query.emailSyncJobs.findFirst({
    where: and(
      eq(emailSyncJobs.connectionId, c.id),
      eq(emailSyncJobs.jobType, "incremental"),
      sql`${emailSyncJobs.createdAt} > now() - make_interval(secs => ${SYNC_NOW_COOLDOWN_SECONDS})`,
    ),
    columns: { id: true },
  });
  if (recent) return { ok: false, error: "too_soon", jobId: recent.id };
  const [job] = await getDb()
    .insert(emailSyncJobs)
    .values({
      connectionId: c.id,
      userId,
      jobType: "incremental",
      status: "queued",
    })
    // An import or another sync running: never two at once.
    .onConflictDoNothing()
    .returning({ id: emailSyncJobs.id });
  return job ? { ok: true, jobId: job.id } : { ok: false, error: "busy" };
}

/** Cron: queue a sync for every connection that's on, connected and due. */
export async function scheduleDueSyncs(): Promise<number> {
  const due = await getDb()
    .select({ id: emailConnections.id, userId: emailConnections.userId })
    .from(emailConnections)
    .where(
      and(
        eq(emailConnections.syncEnabled, true),
        eq(emailConnections.status, "connected"),
        isNull(emailConnections.disconnectedAt),
        or(
          isNull(emailConnections.lastSyncedAt),
          sql`${emailConnections.lastSyncedAt} < now() - make_interval(mins => ${SYNC_EVERY_MINUTES})`,
        ),
        sql`not exists (select 1 from email_sync_jobs j where j.connection_id = ${emailConnections.id}
              and j.status in ('queued', 'running'))`,
      ),
    )
    .limit(50);
  if (!due.length) return 0;
  const rows = await getDb()
    .insert(emailSyncJobs)
    .values(
      due.map((c) => ({
        connectionId: c.id,
        userId: c.userId,
        jobType: "incremental" as const,
        status: "queued" as const,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: emailSyncJobs.id });
  return rows.length;
}

/** For Settings: is a sync running now? */
export async function activeSyncJob(userId: string) {
  return getDb().query.emailSyncJobs.findFirst({
    where: and(
      eq(emailSyncJobs.userId, userId),
      eq(emailSyncJobs.jobType, "incremental"),
      inArray(emailSyncJobs.status, ["queued", "running"]),
    ),
    columns: { id: true },
  });
}

export type SyncView = {
  enabled: boolean;
  runningJobId: string | null;
  lastSyncedAt: Date | null;
  /** ok | recovered | some_unreadable | import_done | reconnect_needed */
  lastSyncStatus: string | null;
  /** The last finished check's results. */
  lastCreated: number;
  lastUpdated: number;
  lastReview: number;
};

export async function syncView(userId: string): Promise<SyncView | null> {
  const db = getDb();
  const c = await db.query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.userId, userId),
      isNull(emailConnections.disconnectedAt),
    ),
    columns: {
      id: true,
      syncEnabled: true,
      lastSyncedAt: true,
      lastSyncStatus: true,
    },
  });
  if (!c) return null;
  const running = await activeSyncJob(userId);
  const last = await db.query.emailSyncJobs.findFirst({
    where: and(
      eq(emailSyncJobs.connectionId, c.id),
      eq(emailSyncJobs.jobType, "incremental"),
      inArray(emailSyncJobs.status, ["completed", "partially_completed"]),
    ),
    orderBy: (j, { desc }) => desc(j.completedAt),
    columns: {
      importedCount: true,
      updatedCount: true,
      reviewCount: true,
      failedCount: true,
    },
  });
  return {
    enabled: c.syncEnabled,
    runningJobId: running?.id ?? null,
    lastSyncedAt: c.lastSyncedAt,
    lastSyncStatus: c.lastSyncStatus,
    lastCreated: last?.importedCount ?? 0,
    lastUpdated: last?.updatedCount ?? 0,
    lastReview: (last?.reviewCount ?? 0) + (last?.failedCount ?? 0),
  };
}
