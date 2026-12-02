import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { encrypt } from "@/lib/crypto";
import { addDaysISO, addMonthsISO, todayInTimeZone } from "@/lib/dates";
import type { ISODate } from "@/lib/dates";
import { getDb } from "@/lib/db";
import {
  emailConnections,
  emailSyncJobs,
  inboundEmails,
  purchases,
  users,
  type ImportPeriod,
  type SyncJobStatus,
} from "@/lib/db/schema";
import { accessTokenFor } from "@/lib/email-connections/connections";
import {
  GmailApiError,
  gmailClient,
  type GmailClient,
} from "@/lib/email-connections/gmail/client";
import type { GmailRef } from "@/lib/email-connections/gmail-ref";
import {
  buildImportQuery,
  internalDateOf,
  matchesImport,
} from "@/lib/email-connections/gmail/messages";
import {
  GoogleOAuthError,
  type FetchLike,
} from "@/lib/email-connections/gmail/oauth";
import { env } from "@/lib/env";
import { MAX_ATTEMPTS, processInboundEmail } from "@/lib/ingest/process";
import { orderStage } from "@/lib/purchases/order-stage";
import { recordEvents } from "@/lib/purchases/record-events";
import { recomputePurchase } from "@/lib/purchases/service";

/**
 * Historical import from a connected Gmail. Runs as short, resumable
 * batches (cron, right after the user confirms, and while the progress page
 * is open); a lease stops two batches running the same job.
 *
 * 1. Scan: list matching messages page by page; record each as an
 *    `inbound_emails` row (source gmail, no content yet) with Gmail's own
 *    arrival time. The page token is saved with the page, so a crash never
 *    double-counts.
 * 2. Read oldest first, so an order's confirmation comes before its refund:
 *    each row gets an encrypted pointer and goes through the normal pipeline.
 * 3. Finish: old orders with no delivery email count as delivered (owner's
 *    decision, 1 Dec 2026), then the summary.
 *
 * Privacy: logs and job errors carry codes only.
 */

export const BATCH_BUDGET_MS = 45_000;
export const LEASE_SECONDS = 90;
export const SCAN_DONE = "__done__";
/** After the catch-up for mail that arrived during the import. */
export const CAUGHT_UP = "__caught_up__";
/** A batch that died mid-email: the email is taken again after this. */
const STUCK_MINUTES = 10;
/** Cron batches stay under cron-job.org's 30 s request timeout. */
export const CRON_BATCH_BUDGET_MS = 25_000;
/** Older imported orders with no delivery email count as delivered. */
export const ASSUME_DELIVERED_AFTER_DAYS = 30;
/** …on this many days after ordering (or their expected date). */
export const ASSUMED_DELIVERY_AFTER_ORDER_DAYS = 5;
/** Imported emails that can be picked up again by a later import. */
const RECLAIMABLE = ["import_cancelled", "gmail_disconnected"];

const ACTIVE: SyncJobStatus[] = ["queued", "running"];

// ---------------------------------------------------------------------------
// Period and job creation
// ---------------------------------------------------------------------------

/** The chosen period as dates the user sees and an instant Gmail searches from. */
export function importRange(
  period: ImportPeriod,
  timeZone: string,
  now = new Date(),
): { dateFrom: ISODate | null; dateTo: ISODate; after: Date | null } {
  const dateTo = todayInTimeZone(timeZone, now);
  if (period === "all") return { dateFrom: null, dateTo, after: null };
  const dateFrom = addMonthsISO(dateTo, -6);
  return {
    dateFrom,
    dateTo,
    after: fromZonedTime(`${dateFrom}T00:00:00`, timeZone),
  };
}

export type StartResult =
  | { ok: true; jobId: string }
  | {
      ok: false;
      error: "confirm_required" | "not_connected" | "already_running";
      jobId?: string;
    };

/** Creates the import. Nothing starts without the user's explicit confirm. */
export async function startImport(
  userId: string,
  period: ImportPeriod,
  confirmed: boolean,
): Promise<StartResult> {
  if (!confirmed) return { ok: false, error: "confirm_required" };
  const db = getDb();
  const connection = await db.query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.userId, userId),
      isNull(emailConnections.disconnectedAt),
      eq(emailConnections.status, "connected"),
    ),
    columns: { id: true },
  });
  if (!connection) return { ok: false, error: "not_connected" };
  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { timezone: true },
  });
  const range = importRange(period, user?.timezone ?? "Asia/Kolkata");

  const [job] = await db
    .insert(emailSyncJobs)
    .values({
      connectionId: connection.id,
      userId,
      jobType: "historical",
      selectedPeriod: period,
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
      status: "queued",
    })
    // One import at a time per mailbox (unique index on active jobs).
    .onConflictDoNothing()
    .returning({ id: emailSyncJobs.id });
  if (job) return { ok: true, jobId: job.id };
  const running = await activeJob(userId);
  return { ok: false, error: "already_running", jobId: running?.id };
}

async function activeJob(userId: string) {
  return getDb().query.emailSyncJobs.findFirst({
    where: and(
      eq(emailSyncJobs.userId, userId),
      inArray(emailSyncJobs.status, ACTIVE),
    ),
    columns: { id: true },
  });
}

/** Stops an import; emails not read yet are released for a later import. */
export async function cancelImport(
  userId: string,
  jobId: string,
): Promise<boolean> {
  const db = getDb();
  const [job] = await db
    .update(emailSyncJobs)
    .set({ status: "cancelled", completedAt: new Date(), leaseUntil: null })
    .where(
      and(
        eq(emailSyncJobs.id, jobId),
        eq(emailSyncJobs.userId, userId),
        inArray(emailSyncJobs.status, ACTIVE),
      ),
    )
    .returning({ id: emailSyncJobs.id });
  if (!job) return false;
  await releaseUnread(jobId, "import_cancelled");
  await refreshCounts(jobId);
  return true;
}

/** Rows scanned but not read yet: marked so a later import takes them again. */
export async function releaseUnread(jobId: string, code: string) {
  await getDb()
    .update(inboundEmails)
    .set({
      status: "ignored",
      errorCode: code,
      rawEncrypted: null,
      processedAt: new Date(),
    })
    .where(
      and(
        eq(inboundEmails.syncJobId, jobId),
        inArray(inboundEmails.status, ["pending", "failed"]),
      ),
    );
}

// ---------------------------------------------------------------------------
// Running a batch
// ---------------------------------------------------------------------------

export type StepDeps = {
  fetch?: FetchLike;
  budgetMs?: number;
  /** Tests: no waiting between Gmail retries. */
  sleep?: (ms: number) => Promise<void>;
};

export type StepOutcome =
  | "busy" // another batch holds the lease, or the job isn't active
  | "continue" // more to do: the next batch carries on
  | "done"
  | "failed";

/** Claims the job for one batch (atomic). */
async function claim(jobId: string) {
  const [job] = await getDb()
    .update(emailSyncJobs)
    .set({
      status: "running",
      leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})`,
      startedAt: sql`coalesce(${emailSyncJobs.startedAt}, now())`,
    })
    .where(
      and(
        eq(emailSyncJobs.id, jobId),
        inArray(emailSyncJobs.status, ACTIVE),
        sql`(${emailSyncJobs.leaseUntil} is null or ${emailSyncJobs.leaseUntil} < now())`,
      ),
    )
    .returning();
  return job ?? null;
}

async function release(
  jobId: string,
  fields: Partial<typeof emailSyncJobs.$inferInsert> = {},
) {
  await getDb()
    .update(emailSyncJobs)
    .set({ ...fields, leaseUntil: null })
    .where(eq(emailSyncJobs.id, jobId));
}

async function stillActive(jobId: string): Promise<boolean> {
  const job = await getDb().query.emailSyncJobs.findFirst({
    where: eq(emailSyncJobs.id, jobId),
    columns: { status: true },
  });
  return job?.status === "running";
}

/** One batch of an import: scan, then read, within the time budget. */
export async function runImportStep(
  jobId: string,
  deps: StepDeps = {},
): Promise<StepOutcome> {
  const job = await claim(jobId);
  if (!job) return "busy";
  const started = Date.now();
  const budget = deps.budgetMs ?? BATCH_BUDGET_MS;
  const timeLeft = () => Date.now() - started < budget;
  const db = getDb();

  const connection = await db.query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.id, job.connectionId),
      isNull(emailConnections.disconnectedAt),
    ),
  });
  if (!connection || connection.status !== "connected") {
    await release(jobId, {
      status: "failed",
      errorSummary: "access_ended",
      completedAt: new Date(),
    });
    await releaseUnread(jobId, "gmail_disconnected");
    return "failed";
  }
  const key = env().DATA_ENCRYPTION_KEY;
  if (!key) throw new Error("encryption_not_configured");

  const gmail = gmailClient({
    baseUrl: env().GMAIL_API_BASE_URL,
    accessToken: (force) =>
      accessTokenFor(connection.id, { fetch: deps.fetch, force }),
    fetch: deps.fetch,
    sleep: deps.sleep,
  });

  try {
    if (job.jobType === "incremental")
      return await runSyncBody(gmail, job, connection, key, timeLeft);

    // Checkpoint for the later sync hand-off, taken before scanning (so
    // mail arriving during the import is caught by the first sync).
    let initialHistoryId = job.initialHistoryId;
    if (!initialHistoryId) {
      initialHistoryId = (await gmail.profile()).historyId;
      await db
        .update(emailSyncJobs)
        .set({ initialHistoryId })
        .where(eq(emailSyncJobs.id, jobId));
    }

    // 1. Scan.
    let pageToken = job.nextPageToken;
    const query = buildImportQuery(
      job.dateFrom
        ? importRangeFrom(job.dateFrom, await userTimeZone(job.userId))
        : null,
    );
    const scanned = () => pageToken === SCAN_DONE || pageToken === CAUGHT_UP;
    while (!scanned() && timeLeft()) {
      if (!(await stillActive(jobId))) return "busy";
      pageToken = await scanPage(gmail, {
        jobId,
        userId: job.userId,
        accountId: connection.providerAccountId,
        query,
        pageToken,
      });
    }

    // 2. Read, oldest first (only once the whole period is listed).
    if (scanned()) await readQueued(jobId, connection.id, key, timeLeft);

    // 3. Catch-up: mail that reached Gmail while the import ran (the search
    // listed the period at its start). Once, after everything is read.
    if (pageToken === SCAN_DONE && timeLeft() && !(await hasWork(jobId))) {
      await catchUp(gmail, {
        jobId,
        userId: job.userId,
        accountId: connection.providerAccountId,
        connectionId: connection.id,
        startHistoryId: initialHistoryId,
        fallbackSince: new Date(
          (job.startedAt ?? new Date()).getTime() - 86_400_000,
        ),
      });
      pageToken = CAUGHT_UP;
      if (timeLeft()) await readQueued(jobId, connection.id, key, timeLeft);
    }

    const counts = await refreshCounts(jobId);
    if (pageToken !== CAUGHT_UP || (await hasWork(jobId))) {
      await release(jobId, { errorSummary: null });
      return "continue";
    }

    // 4. Finish.
    await assumeOldOrdersDelivered(jobId, job.userId);
    await release(jobId, {
      status: counts.failed > 0 ? "partially_completed" : "completed",
      completedAt: new Date(),
      errorSummary: null,
    });
    await db
      .update(emailConnections)
      .set({ lastSyncedAt: new Date(), lastSyncStatus: "import_done" })
      .where(eq(emailConnections.id, connection.id));
    return "done";
  } catch (error) {
    if (
      error instanceof GoogleOAuthError &&
      (error.code === "invalid_grant" || error.code === "not_connected")
    ) {
      // accessTokenFor already marked the connection expired.
      await release(jobId, {
        status: "failed",
        errorSummary: "access_ended",
        completedAt: new Date(),
      });
      await releaseUnread(jobId, "gmail_disconnected");
      return "failed";
    }
    if (
      (error instanceof GmailApiError || error instanceof GoogleOAuthError) &&
      error.retryable
    ) {
      // Google is busy: the next batch carries on from the saved checkpoint.
      await release(jobId, { errorSummary: "gmail_busy" });
      return "continue";
    }
    const code =
      error instanceof GmailApiError || error instanceof GoogleOAuthError
        ? `gmail_${error.code}`
        : "unexpected";
    console.warn(`[gmail-import] job ${jobId} failed: ${code}`);
    await release(jobId, {
      status: "failed",
      errorSummary: code,
      completedAt: new Date(),
    });
    await refreshCounts(jobId);
    return "failed";
  }
}

/**
 * Work left for this import: emails not read yet, a batch that died while
 * reading one (taken again after 10 minutes), or a temporary failure still
 * within its retries (Gmail busy, network).
 */
function workCondition(jobId: string) {
  return and(
    eq(inboundEmails.syncJobId, jobId),
    sql`(${inboundEmails.status} in ('pending', 'processing')
      or (${inboundEmails.status} = 'failed' and ${inboundEmails.attempts} < ${MAX_ATTEMPTS}))`,
  );
}

async function hasWork(jobId: string): Promise<boolean> {
  return (await getDb().$count(inboundEmails, workCondition(jobId))) > 0;
}

/** Reads what's ready, oldest first, until the time is up or nothing's ready. */
async function readQueued(
  jobId: string,
  connectionId: string,
  key: string,
  timeLeft: () => boolean,
) {
  const db = getDb();
  // A batch that died mid-email left it "processing": take it again.
  await db
    .update(inboundEmails)
    .set({ status: "pending" })
    .where(
      and(
        eq(inboundEmails.syncJobId, jobId),
        eq(inboundEmails.status, "processing"),
        sql`${inboundEmails.processedAt} < now() - make_interval(mins => ${STUCK_MINUTES})`,
      ),
    );
  while (timeLeft()) {
    if (!(await stillActive(jobId))) return;
    const next = await db
      .select({
        id: inboundEmails.id,
        key: inboundEmails.providerMessageId,
        hasPointer: sql<boolean>`${inboundEmails.rawEncrypted} is not null`,
      })
      .from(inboundEmails)
      .where(
        and(
          eq(inboundEmails.syncJobId, jobId),
          sql`(${inboundEmails.status} = 'pending'
            or (${inboundEmails.status} = 'failed' and ${inboundEmails.attempts} < ${MAX_ATTEMPTS}
                and ${inboundEmails.processedAt} < now() - (interval '1 minute' * ${inboundEmails.attempts})))`,
        ),
      )
      .orderBy(asc(inboundEmails.receivedAt))
      .limit(5);
    if (!next.length) return;
    for (const row of next) {
      if (!row.hasPointer) {
        const ref: GmailRef = {
          provider: "gmail",
          connectionId,
          messageId: row.key!.split(":").at(-1)!,
        };
        // Only if it's still waiting (a cancel may have released it).
        const [ready] = await db
          .update(inboundEmails)
          .set({ rawEncrypted: encrypt(JSON.stringify(ref), key) })
          .where(
            and(
              eq(inboundEmails.id, row.id),
              eq(inboundEmails.status, "pending"),
              isNull(inboundEmails.rawEncrypted),
            ),
          )
          .returning({ id: inboundEmails.id });
        if (!ready) continue;
      }
      // Claims the row itself, so a retry cron running at once is harmless.
      await processInboundEmail(row.id);
    }
  }
}

/**
 * Finds order emails that reached Gmail after the import's search: Gmail's
 * change history since the checkpoint taken at the start (or, if Gmail has
 * forgotten that checkpoint, a search since the import started). Each is
 * checked against the same filter as the search before it's queued. Saves
 * the newest checkpoint on the connection for the optional sync later.
 */
async function catchUp(
  gmail: GmailClient,
  p: {
    jobId: string;
    userId: string;
    accountId: string;
    connectionId: string;
    /** Gmail's checkpoint to read changes from. */
    startHistoryId: string;
    /** If Gmail forgot the checkpoint: search from this moment instead. */
    fallbackSince: Date;
  },
): Promise<{ recovered: boolean }> {
  const found = new Set<string>();
  let latest: string | null = null;
  let recovered = false;
  try {
    let pageToken: string | null = null;
    do {
      const page = await gmail.history(p.startHistoryId, pageToken);
      page.ids.forEach((id) => found.add(id));
      latest = page.historyId ?? latest;
      pageToken = page.nextPageToken;
    } while (pageToken);
  } catch (error) {
    if (!(error instanceof GmailApiError && error.code === "history_expired"))
      throw error;
    // Never silent: fall back to a search (reported as "recovered").
    recovered = true;
    let pageToken: string | null = null;
    do {
      const page = await gmail.list(
        buildImportQuery(p.fallbackSince),
        pageToken,
      );
      page.ids.forEach((id) => found.add(id));
      pageToken = page.nextPageToken;
    } while (pageToken);
    latest = (await gmail.profile()).historyId;
  }

  // Already recorded (by this or an earlier import): nothing to check.
  const keys = [...found].map((id) =>
    gmailMessageKey(p.userId, p.accountId, id),
  );
  const known = new Set(
    keys.length
      ? (
          await getDb()
            .select({ key: inboundEmails.providerMessageId })
            .from(inboundEmails)
            .where(inArray(inboundEmails.providerMessageId, keys))
        ).map((r) => r.key)
      : [],
  );
  const fresh: { id: string; at: Date | null }[] = [];
  for (const id of found) {
    if (known.has(gmailMessageKey(p.userId, p.accountId, id))) continue;
    try {
      const m = await gmail.metadata(id);
      if (matchesImport(m.subject, m.labelIds))
        fresh.push({ id, at: internalDateOf(m) });
    } catch (error) {
      // Deleted again since: nothing to read.
      if (error instanceof GmailApiError && error.code === "not_found")
        continue;
      throw error;
    }
  }

  await getDb().transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: emailSyncJobs.status })
      .from(emailSyncJobs)
      .where(eq(emailSyncJobs.id, p.jobId))
      .for("update");
    if (locked?.status !== "running") return;
    if (fresh.length) {
      await tx
        .insert(inboundEmails)
        .values(
          fresh.map((m) => ({
            userId: p.userId,
            providerMessageId: gmailMessageKey(p.userId, p.accountId, m.id),
            source: "gmail" as const,
            syncJobId: p.jobId,
            status: "pending" as const,
            receivedAt: m.at ?? new Date(),
          })),
        )
        .onConflictDoNothing();
    }
    await tx
      .update(emailSyncJobs)
      .set({
        totalCandidates: sql`${emailSyncJobs.totalCandidates} + ${fresh.length}`,
        nextPageToken: CAUGHT_UP,
      })
      .where(eq(emailSyncJobs.id, p.jobId));
    if (latest) {
      // The next sync continues from here. Advanced only together with
      // recording what was found, so a crash can't skip anything.
      await tx
        .update(emailConnections)
        .set({ lastHistoryId: latest })
        .where(eq(emailConnections.id, p.connectionId));
    }
  });
  return { recovered };
}

/**
 * One run of the optional sync: what Gmail added since the connection's
 * checkpoint (Phase 3 saves it at the end of an import), filtered like the
 * import, recorded, then read. Same pipeline, same rules, no assumed
 * deliveries (these orders are new).
 */
async function runSyncBody(
  gmail: GmailClient,
  job: typeof emailSyncJobs.$inferSelect,
  connection: typeof emailConnections.$inferSelect,
  key: string,
  timeLeft: () => boolean,
): Promise<StepOutcome> {
  const db = getDb();
  let recovered = job.errorSummary === "history_recovered";
  if (job.nextPageToken !== CAUGHT_UP) {
    if (!connection.lastHistoryId) {
      // Never imported: start from now (sync never back-fills; that's what
      // the import is for).
      const { historyId } = await gmail.profile();
      await db.transaction(async (tx) => {
        await tx
          .update(emailConnections)
          .set({ lastHistoryId: historyId })
          .where(eq(emailConnections.id, connection.id));
        await tx
          .update(emailSyncJobs)
          .set({ nextPageToken: CAUGHT_UP })
          .where(eq(emailSyncJobs.id, job.id));
      });
    } else {
      const since =
        connection.lastSyncedAt ?? connection.createdAt ?? new Date();
      ({ recovered } = await catchUp(gmail, {
        jobId: job.id,
        userId: job.userId,
        accountId: connection.providerAccountId,
        connectionId: connection.id,
        startHistoryId: connection.lastHistoryId,
        fallbackSince: new Date(since.getTime() - 86_400_000),
      }));
      if (recovered)
        await db
          .update(emailSyncJobs)
          .set({ errorSummary: "history_recovered" })
          .where(eq(emailSyncJobs.id, job.id));
    }
  }
  if (timeLeft()) await readQueued(job.id, connection.id, key, timeLeft);
  const counts = await refreshCounts(job.id);
  if (await hasWork(job.id)) {
    await release(job.id);
    return "continue";
  }
  await release(job.id, {
    status: counts.failed > 0 ? "partially_completed" : "completed",
    completedAt: new Date(),
  });
  await db
    .update(emailConnections)
    .set({
      lastSyncedAt: new Date(),
      // Recovery is reported, never silent.
      lastSyncStatus: recovered
        ? "recovered"
        : counts.failed > 0
          ? "some_unreadable"
          : "ok",
    })
    .where(eq(emailConnections.id, connection.id));
  return "done";
}

async function userTimeZone(userId: string) {
  const u = await getDb().query.users.findFirst({
    where: eq(users.id, userId),
    columns: { timezone: true },
  });
  return u?.timezone ?? "Asia/Kolkata";
}

function importRangeFrom(dateFrom: ISODate, timeZone: string): Date {
  return fromZonedTime(`${dateFrom}T00:00:00`, timeZone);
}

/** The row key: per user and Google account, so retries never duplicate. */
export function gmailMessageKey(
  userId: string,
  accountId: string,
  messageId: string,
) {
  return `gmail:${userId}:${accountId}:${messageId}`;
}

/** Lists one page, records it, and saves the next page token together. */
async function scanPage(
  gmail: GmailClient,
  p: {
    jobId: string;
    userId: string;
    accountId: string;
    query: string;
    pageToken: string | null;
  },
): Promise<string> {
  const page = await gmail.list(p.query, p.pageToken);
  // Arrival times, a few at a time (cheap "minimal" reads).
  const dates = new Map<string, Date | null>();
  for (let i = 0; i < page.ids.length; i += 10) {
    const chunk = page.ids.slice(i, i + 10);
    const got = await Promise.all(chunk.map((id) => gmail.minimal(id)));
    got.forEach((m, j) => dates.set(chunk[j], internalDateOf(m)));
  }
  const next = page.nextPageToken ?? SCAN_DONE;
  return getDb().transaction(async (tx) => {
    // Locks the job: a cancel or disconnect either waits for this page or
    // wins, and then nothing more is recorded.
    const [locked] = await tx
      .select({ status: emailSyncJobs.status })
      .from(emailSyncJobs)
      .where(eq(emailSyncJobs.id, p.jobId))
      .for("update");
    if (locked?.status !== "running") return SCAN_DONE;
    if (page.ids.length) {
      await tx
        .insert(inboundEmails)
        .values(
          page.ids.map((id) => ({
            userId: p.userId,
            providerMessageId: gmailMessageKey(p.userId, p.accountId, id),
            source: "gmail" as const,
            syncJobId: p.jobId,
            status: "pending" as const,
            // Gmail's arrival time: Review shows it, and reading goes oldest first.
            receivedAt: dates.get(id) ?? new Date(),
          })),
        )
        .onConflictDoUpdate({
          target: inboundEmails.providerMessageId,
          // Already read by an earlier import: left alone (counted as such).
          // Released or failed ones are taken again by this import.
          set: {
            syncJobId: p.jobId,
            status: "pending",
            errorCode: null,
            attempts: 0,
            rawEncrypted: null,
          },
          setWhere: sql`(${inboundEmails.status} = 'ignored' and ${inboundEmails.errorCode} in (${sql.join(
            RECLAIMABLE.map((c) => sql`${c}`),
            sql`, `,
          )})) or ${inboundEmails.status} = 'failed' or (${inboundEmails.status} = 'pending' and ${inboundEmails.rawEncrypted} is null)`,
        });
    }
    await tx
      .update(emailSyncJobs)
      .set({
        totalCandidates: sql`${emailSyncJobs.totalCandidates} + ${page.ids.length}`,
        nextPageToken: next,
      })
      .where(eq(emailSyncJobs.id, p.jobId));
    return next;
  });
}

// ---------------------------------------------------------------------------
// Counts and the end of an import
// ---------------------------------------------------------------------------

export type ImportCounts = {
  scanned: number;
  processed: number;
  created: number;
  updated: number;
  /** Placed in Review because the order wasn't clear. */
  review: number;
  /** Not an order, or already imported before. */
  skipped: number;
  /** Couldn't be fetched or read (also listed in Review, to add by hand). */
  failed: number;
};

/** Counts from the rows themselves, so a resumed import stays accurate. */
export async function refreshCounts(jobId: string): Promise<ImportCounts> {
  const db = getDb();
  const [row] = await db.execute<{
    total: number;
    finished: number;
    review: number;
    unreadable: number;
    ignored: number;
    created: number;
    updated: number;
    nothing: number;
  }>(sql`
    select
      count(*)::int as total,
      count(*) filter (where ie.status in ('parsed', 'needs_review', 'ignored')
        or (ie.status = 'failed' and ie.attempts >= ${MAX_ATTEMPTS}))::int as finished,
      count(*) filter (where ie.status = 'needs_review'
        and ie.review_reason is distinct from 'critical_extraction_failure')::int as review,
      count(*) filter (where (ie.status = 'needs_review' and ie.review_reason = 'critical_extraction_failure')
        or (ie.status = 'failed' and ie.attempts >= ${MAX_ATTEMPTS}))::int as unreadable,
      count(*) filter (where ie.status = 'ignored')::int as ignored,
      count(*) filter (where ie.status = 'parsed' and exists (
        select 1 from purchase_events e where e.inbound_email_id = ie.id and e.kind = 'created'))::int as created,
      count(*) filter (where ie.status = 'parsed' and ie.purchase_id is not null and not exists (
        select 1 from purchase_events e where e.inbound_email_id = ie.id and e.kind = 'created'))::int as updated,
      count(*) filter (where ie.status = 'parsed' and ie.purchase_id is null)::int as nothing
    from inbound_emails ie
    where ie.sync_job_id = ${jobId}`);
  const job = await db.query.emailSyncJobs.findFirst({
    where: eq(emailSyncJobs.id, jobId),
    columns: { totalCandidates: true },
  });
  const scanned = job?.totalCandidates ?? 0;
  // Listed but recorded by an earlier import: already in KeepTrack.
  const already = Math.max(0, scanned - row.total);
  const counts: ImportCounts = {
    scanned,
    processed: row.finished + already,
    created: row.created,
    updated: row.updated,
    review: row.review,
    skipped: row.ignored + row.nothing + already,
    failed: row.unreadable,
  };
  await db
    .update(emailSyncJobs)
    .set({
      processedCount: counts.processed,
      importedCount: counts.created,
      updatedCount: counts.updated,
      reviewCount: counts.review,
      skippedCount: counts.skipped,
      failedCount: counts.failed,
    })
    .where(eq(emailSyncJobs.id, jobId));
  return counts;
}

/**
 * Orders this import created that are over 30 days old and still not
 * delivered (no delivery email in Gmail) count as delivered: on their
 * expected date if it passed, else 5 days after ordering. So they don't sit
 * under "On the way" or trigger "Did it arrive?". Runs once, at the end, so
 * a real delivery email in the same import always wins.
 */
export async function assumeOldOrdersDelivered(
  jobId: string,
  userId: string,
): Promise<number> {
  const db = getDb();
  const timeZone = await userTimeZone(userId);
  const today = todayInTimeZone(timeZone);
  const cutoff = addDaysISO(today, -ASSUME_DELIVERED_AFTER_DAYS);
  const created = await db
    .select({ id: purchases.id })
    .from(purchases)
    .where(
      and(
        eq(purchases.userId, userId),
        isNull(purchases.deletedAt),
        inArray(purchases.status, ["active", "expired"]),
        sql`${purchases.orderDate} < ${cutoff}`,
        sql`exists (
          select 1 from purchase_events e
          join inbound_emails ie on ie.id = e.inbound_email_id
          where e.purchase_id = ${purchases.id} and e.kind = 'created'
            and ie.sync_job_id = ${jobId})`,
      ),
    );
  let n = 0;
  for (const { id } of created) {
    const p = await db.query.purchases.findFirst({
      where: eq(purchases.id, id),
      columns: {
        orderDate: true,
        shippingStatus: true,
        deliveryDate: true,
        deliveryDateEstimated: true,
        userEditedFields: true,
      },
    });
    if (!p || orderStage(p) === "delivered") continue;
    if (p.userEditedFields?.includes("deliveryDate")) continue;
    const fallback = addDaysISO(p.orderDate, ASSUMED_DELIVERY_AFTER_ORDER_DAYS);
    const expected =
      p.deliveryDate && p.deliveryDateEstimated && p.deliveryDate < today
        ? p.deliveryDate
        : null;
    const on = expected ?? (fallback < today ? fallback : today);
    await db.transaction(async (tx) => {
      await tx
        .update(purchases)
        .set({ deliveryDate: on, deliveryDateEstimated: false })
        .where(eq(purchases.id, id));
      await recordEvents(tx, userId, [
        {
          purchaseId: id,
          kind: "delivered",
          source: "email",
          occurredOn: on,
          // Shown as "Counted as delivered…" in the order's history.
          before: "assumed",
          after: on,
        },
      ]);
      await recomputePurchase(tx, id, timeZone);
    });
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// What the page shows
// ---------------------------------------------------------------------------

export type ImportView = {
  id: string;
  status: SyncJobStatus;
  selectedPeriod: ImportPeriod | null;
  dateFrom: ISODate | null;
  dateTo: ISODate | null;
  scanDone: boolean;
  scanned: number;
  processed: number;
  created: number;
  updated: number;
  review: number;
  skipped: number;
  failed: number;
  errorSummary: string | null;
  completedAt: Date | null;
};

/** The user's latest import (or one by id), for Settings → Connected email. */
export async function latestImport(
  userId: string,
  jobId?: string,
): Promise<ImportView | null> {
  const db = getDb();
  const job = await db.query.emailSyncJobs.findFirst({
    where: and(
      eq(emailSyncJobs.userId, userId),
      eq(emailSyncJobs.jobType, "historical"),
      ...(jobId ? [eq(emailSyncJobs.id, jobId)] : []),
    ),
    orderBy: (j, { desc }) => desc(j.createdAt),
  });
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    selectedPeriod: job.selectedPeriod,
    dateFrom: job.dateFrom,
    dateTo: job.dateTo,
    scanDone:
      job.nextPageToken === SCAN_DONE || job.nextPageToken === CAUGHT_UP,
    scanned: job.totalCandidates,
    processed: job.processedCount,
    created: job.importedCount,
    updated: job.updatedCount,
    review: job.reviewCount,
    skipped: job.skippedCount,
    failed: job.failedCount,
    errorSummary: job.errorSummary,
    completedAt: job.completedAt,
  };
}

/** Cron: advance every active import or sync a batch each (time-boxed overall). */
export async function runActiveJobs(
  budgetMs = CRON_BATCH_BUDGET_MS,
): Promise<number> {
  const jobs = await getDb()
    .select({ id: emailSyncJobs.id })
    .from(emailSyncJobs)
    .where(
      and(
        inArray(emailSyncJobs.status, ACTIVE),
        sql`(${emailSyncJobs.leaseUntil} is null or ${emailSyncJobs.leaseUntil} < now())`,
      ),
    )
    .orderBy(asc(emailSyncJobs.createdAt))
    .limit(10);
  const started = Date.now();
  let ran = 0;
  for (const j of jobs) {
    const left = budgetMs - (Date.now() - started);
    if (left < 3_000) break;
    if ((await runImportStep(j.id, { budgetMs: left })) !== "busy") ran++;
  }
  return ran;
}
