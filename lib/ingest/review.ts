import "server-only";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  inboundEmails,
  purchases,
  type EmailReviewReason,
} from "@/lib/db/schema";
import { todayInTimeZone, type ISODate } from "@/lib/dates";
import { decryptionKeys, env } from "@/lib/env";
import { readReviewData, type ReviewData } from "@/lib/ingest/process";
import { applyOrder } from "@/lib/ingest/upsert";
import type { FieldErrors, PurchaseInput } from "@/lib/purchases/input";
import { recordEvents } from "@/lib/purchases/record-events";
import { createManualPurchase } from "@/lib/purchases/service";
import type { CurrentUser } from "@/lib/session";

/** A purchase the email might belong to, as shown under Review. */
export type ReviewCandidate = {
  id: string;
  title: string;
  storeName: string;
  orderDate: ISODate;
  totalAmount: string | null;
  currency: string | null;
  externalOrderId: string | null;
};

export type ReviewEmail = {
  id: string;
  fromDomain: string | null;
  receivedAt: Date;
  reason: EmailReviewReason;
  /** What we read; null when nothing could be read (or it has expired). */
  data: ReviewData | null;
  /** The orders it fits (ambiguous), else this store's recent orders. */
  candidates: ReviewCandidate[];
  /** The fitting orders are an exact shortlist, not just suggestions. */
  ambiguous: boolean;
};

const REVIEW_DAYS = 30;

function key(): string | null {
  return env().DATA_ENCRYPTION_KEY ?? null;
}

function ownEmail(userId: string, emailId: string) {
  return and(
    eq(inboundEmails.id, emailId),
    eq(inboundEmails.userId, userId),
    eq(inboundEmails.status, "needs_review"),
  );
}

function titleOf(p: { storeName: string; items: { name: string }[] }) {
  if (p.items.length === 1) return p.items[0].name;
  if (p.items.length > 1)
    return `${p.items[0].name} + ${p.items.length - 1} more`;
  return `Order from ${p.storeName}`;
}

/** Emails waiting for the user under Review, newest first. */
export async function listReviewEmails(
  user: CurrentUser,
): Promise<ReviewEmail[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: inboundEmails.id,
      fromDomain: inboundEmails.fromDomain,
      receivedAt: inboundEmails.receivedAt,
      reason: inboundEmails.reviewReason,
      reviewData: inboundEmails.reviewData,
    })
    .from(inboundEmails)
    .where(
      and(
        eq(inboundEmails.userId, user.id),
        eq(inboundEmails.status, "needs_review"),
        gt(
          inboundEmails.receivedAt,
          sql`now() - make_interval(days => ${REVIEW_DAYS})`,
        ),
      ),
    )
    .orderBy(desc(inboundEmails.receivedAt))
    .limit(20);
  if (!rows.length) return [];

  const k = key();
  const emails = rows.map((r) => ({
    ...r,
    reason: r.reason ?? ("critical_extraction_failure" as const),
    data: k ? readReviewData(r.reviewData, decryptionKeys()) : null,
  }));

  // Candidates: the ambiguous shortlist, or recent orders from the same store.
  const listed = new Set(
    emails.flatMap((e) => e.data?.reviews.flatMap((r) => r.candidates) ?? []),
  );
  const stores = new Set(
    emails
      .map((e) => e.data?.storeName.toLowerCase())
      .filter((s): s is string => Boolean(s)),
  );
  const matchers = [
    listed.size ? inArray(purchases.id, [...listed]) : null,
    stores.size
      ? inArray(sql<string>`lower(${purchases.storeName})`, [...stores])
      : null,
  ].filter((m) => m !== null);
  const pool = !matchers.length
    ? []
    : await db.query.purchases.findMany({
        where: and(
          eq(purchases.userId, user.id),
          isNull(purchases.deletedAt),
          or(...matchers),
        ),
        columns: {
          id: true,
          storeName: true,
          orderDate: true,
          totalAmount: true,
          currency: true,
          externalOrderId: true,
        },
        with: { items: { columns: { name: true } } },
        orderBy: [desc(purchases.orderDate)],
        limit: 100,
      });
  const toCandidate = (p: (typeof pool)[number]): ReviewCandidate => ({
    id: p.id,
    title: titleOf(p),
    storeName: p.storeName,
    orderDate: p.orderDate,
    totalAmount: p.totalAmount,
    currency: p.currency,
    externalOrderId: p.externalOrderId,
  });

  return emails.map((e) => {
    const shortlist = e.data?.reviews.flatMap((r) => r.candidates) ?? [];
    const ambiguous = shortlist.length > 0;
    const candidates = ambiguous
      ? pool.filter((p) => shortlist.includes(p.id))
      : pool
          .filter(
            (p) =>
              e.data &&
              p.storeName.toLowerCase() === e.data.storeName.toLowerCase(),
          )
          .slice(0, 5);
    return {
      id: e.id,
      fromDomain: e.fromDomain,
      receivedAt: e.receivedAt,
      reason: e.reason,
      data: e.data,
      candidates: candidates.map(toCandidate),
      ambiguous,
    };
  });
}

/** The saved data for one email under Review (for "Add as new order"). */
export async function getReviewEmail(
  user: CurrentUser,
  emailId: string,
): Promise<{ id: string; data: ReviewData | null } | null> {
  const row = await getDb().query.inboundEmails.findFirst({
    where: ownEmail(user.id, emailId),
    columns: { id: true, reviewData: true },
  });
  if (!row) return null;
  const k = key();
  return {
    id: row.id,
    data: k ? readReviewData(row.reviewData, decryptionKeys()) : null,
  };
}

/** Done with Review: link the purchase (if any) and drop the saved data. */
async function resolve(
  userId: string,
  emailId: string,
  outcome: { purchaseId: string } | { ignored: true },
) {
  await getDb()
    .update(inboundEmails)
    .set(
      "purchaseId" in outcome
        ? {
            status: "parsed",
            purchaseId: outcome.purchaseId,
            reviewReason: null,
            reviewData: null,
          }
        : {
            status: "ignored",
            errorCode: "dismissed",
            reviewReason: null,
            reviewData: null,
          },
    )
    .where(ownEmail(userId, emailId));
}

type Result = { ok: true; purchaseId?: string } | { ok: false; error: string };

/** "This is about that order": apply the email to a purchase the user picked. */
export async function attachReviewEmail(
  user: CurrentUser,
  emailId: string,
  purchaseId: string,
): Promise<Result> {
  const email = await getReviewEmail(user, emailId);
  if (!email) return { ok: false, error: "This email was already handled." };
  if (!email.data?.reviews.length) {
    return {
      ok: false,
      error: "We couldn't read this email. Add the details by hand instead.",
    };
  }
  const db = getDb();
  const target = await db.query.purchases.findFirst({
    where: and(
      eq(purchases.id, purchaseId),
      eq(purchases.userId, user.id),
      isNull(purchases.deletedAt),
    ),
    columns: { id: true },
  });
  if (!target) return { ok: false, error: "That order wasn't found." };

  const today = todayInTimeZone(user.timezone);
  const { data } = email;
  for (const r of data.reviews) {
    const res = await applyOrder(db, {
      userId: user.id,
      timeZone: user.timezone,
      store: data.storeId ? { id: data.storeId, name: data.storeName } : null,
      storeName: data.storeName,
      currencyFallback: user.defaultCurrency,
      // The user says it's this order: its number fills in a missing one.
      order: r.order,
      emailDate: data.emailDate,
      today,
      confidence: r.order.confidence,
      extraReasons: [],
      outForDelivery: r.outForDelivery,
      refundCompleted: r.refundCompleted,
      returnProgress: r.returnProgress,
      targetPurchaseId: purchaseId,
      inboundEmailId: emailId,
    });
    if (res.outcome === "ignored" && res.reason === "purchase_not_found") {
      return { ok: false, error: "That order wasn't found." };
    }
  }
  await recordEvents(db, user.id, [
    {
      purchaseId,
      inboundEmailId: emailId,
      kind: "email_matched",
      source: "user",
      occurredOn: today,
    },
  ]);
  await resolve(user.id, emailId, { purchaseId });
  return { ok: true, purchaseId };
}

/** "Add as new order": the user checked and saved the prefilled form. */
export async function createFromReviewEmail(
  user: CurrentUser,
  emailId: string,
  input: PurchaseInput,
): Promise<{ ok: true; id: string } | { ok: false; errors: FieldErrors }> {
  const email = await getReviewEmail(user, emailId);
  if (!email) {
    return {
      ok: false,
      errors: { _form: "This email was already handled." },
    };
  }
  const res = await createManualPurchase(user, input, { source: "email" });
  if (res.ok) await resolve(user.id, emailId, { purchaseId: res.id });
  return res;
}

/** "Ignore": not an order the user wants to track. */
export async function ignoreReviewEmail(
  user: CurrentUser,
  emailId: string,
): Promise<Result> {
  const email = await getReviewEmail(user, emailId);
  if (!email) return { ok: false, error: "This email was already handled." };
  await resolve(user.id, emailId, { ignored: true });
  return { ok: true };
}
