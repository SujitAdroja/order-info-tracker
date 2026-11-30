import "server-only";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { inboundEmails, type EmailReviewReason } from "@/lib/db/schema";

export type UnreadableEmail = {
  id: string;
  fromDomain: string | null;
  receivedAt: Date;
  reviewReason: EmailReviewReason | null;
};

/** Emails waiting for the user under Review (last 30 days). */
export async function listUnreadableEmails(
  userId: string,
): Promise<UnreadableEmail[]> {
  return getDb()
    .select({
      id: inboundEmails.id,
      fromDomain: inboundEmails.fromDomain,
      receivedAt: inboundEmails.receivedAt,
      reviewReason: inboundEmails.reviewReason,
    })
    .from(inboundEmails)
    .where(
      and(
        eq(inboundEmails.userId, userId),
        eq(inboundEmails.status, "needs_review"),
        gt(inboundEmails.receivedAt, sql`now() - interval '30 days'`),
      ),
    )
    .orderBy(desc(inboundEmails.receivedAt))
    .limit(20);
}
