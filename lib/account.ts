import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { getDb } from "@/lib/db";
import {
  auditLog,
  emailConnections,
  emailSyncJobs,
  forwardingAddresses,
  inboundEmails,
  purchaseEvents,
  purchaseItems,
  purchases,
  pushSubscriptions,
  reminders,
  users,
  verificationTokens,
} from "@/lib/db/schema";
import { env } from "@/lib/env";
import { toCsv } from "@/lib/csv";
import { formatForwardingAddress } from "@/lib/forwarding";
import { ensureForwardingAddress } from "@/lib/users";
import { revokeAllForUser } from "@/lib/email-connections/connections";

// ---------------------------------------------------------------------------
// EC-ACC-05: export
// ---------------------------------------------------------------------------

/**
 * Everything we hold about the user, as JSON + CSV in a zip. Raw emails are
 * never kept, so the email history lists metadata only.
 */
export async function exportUserData(userId: string): Promise<Uint8Array> {
  const db = getDb();
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new Error("user_not_found");
  const domain = env().INBOUND_DOMAIN;

  const addresses = await db
    .select()
    .from(forwardingAddresses)
    .where(eq(forwardingAddresses.userId, userId))
    .orderBy(asc(forwardingAddresses.createdAt));
  const purchaseRows = await db
    .select()
    .from(purchases)
    .where(eq(purchases.userId, userId))
    .orderBy(desc(purchases.orderDate));
  const itemRows = purchaseRows.length
    ? await db
        .select()
        .from(purchaseItems)
        .where(
          inArray(
            purchaseItems.purchaseId,
            purchaseRows.map((p) => p.id),
          ),
        )
        .orderBy(asc(purchaseItems.name))
    : [];
  const historyRows = await db
    .select({
      purchaseId: purchaseEvents.purchaseId,
      itemId: purchaseEvents.itemId,
      occurredOn: purchaseEvents.occurredOn,
      kind: purchaseEvents.kind,
      source: purchaseEvents.source,
      before: purchaseEvents.before,
      after: purchaseEvents.after,
      createdAt: purchaseEvents.createdAt,
    })
    .from(purchaseEvents)
    .where(eq(purchaseEvents.userId, userId))
    .orderBy(asc(purchaseEvents.createdAt));
  const reminderRows = await db
    .select()
    .from(reminders)
    .where(eq(reminders.userId, userId))
    .orderBy(asc(reminders.sendAt));
  const emailRows = await db
    .select({
      receivedAt: inboundEmails.receivedAt,
      fromDomain: inboundEmails.fromDomain,
      emailType: inboundEmails.emailType,
      status: inboundEmails.status,
      purchaseId: inboundEmails.purchaseId,
      source: inboundEmails.source,
    })
    .from(inboundEmails)
    .where(eq(inboundEmails.userId, userId))
    .orderBy(desc(inboundEmails.receivedAt));
  // Connected Gmail: what we know about it, never the tokens.
  const connectionRows = await db
    .select({
      id: emailConnections.id,
      provider: emailConnections.provider,
      emailAddress: emailConnections.emailAddress,
      status: emailConnections.status,
      scopes: emailConnections.scopes,
      syncEnabled: emailConnections.syncEnabled,
      lastSyncedAt: emailConnections.lastSyncedAt,
      createdAt: emailConnections.createdAt,
      disconnectedAt: emailConnections.disconnectedAt,
    })
    .from(emailConnections)
    .where(eq(emailConnections.userId, userId))
    .orderBy(asc(emailConnections.createdAt));
  const jobRows = await db
    .select({
      connectionId: emailSyncJobs.connectionId,
      jobType: emailSyncJobs.jobType,
      selectedPeriod: emailSyncJobs.selectedPeriod,
      dateFrom: emailSyncJobs.dateFrom,
      dateTo: emailSyncJobs.dateTo,
      status: emailSyncJobs.status,
      processedCount: emailSyncJobs.processedCount,
      importedCount: emailSyncJobs.importedCount,
      updatedCount: emailSyncJobs.updatedCount,
      reviewCount: emailSyncJobs.reviewCount,
      skippedCount: emailSyncJobs.skippedCount,
      failedCount: emailSyncJobs.failedCount,
      createdAt: emailSyncJobs.createdAt,
      completedAt: emailSyncJobs.completedAt,
    })
    .from(emailSyncJobs)
    .where(eq(emailSyncJobs.userId, userId))
    .orderBy(asc(emailSyncJobs.createdAt));
  const devices = await db.$count(
    pushSubscriptions,
    eq(pushSubscriptions.userId, userId),
  );

  const account = {
    email: user.email,
    name: user.name,
    timezone: user.timezone,
    defaultCurrency: user.defaultCurrency,
    reminderHour: user.reminderHour,
    emailRemindersEnabled: user.emailRemindersEnabled,
    gmailForwardingVerified: user.gmailForwardingVerified,
    pushDevices: devices,
    createdAt: user.createdAt,
    forwardingAddresses: addresses.map((a) => ({
      address: formatForwardingAddress(a.localPart, domain),
      active: a.active,
      createdAt: a.createdAt,
      deactivatedAt: a.deactivatedAt,
    })),
  };
  const purchasesJson = purchaseRows.map((p) => ({
    ...p,
    items: itemRows.filter((i) => i.purchaseId === p.id),
  }));
  const generatedAt = new Date().toISOString();

  const files: Record<string, Uint8Array> = {
    "README.txt": strToU8(
      [
        "KeepTrack data export",
        `Generated: ${generatedAt}`,
        "",
        "account.json        Your profile, settings and forwarding addresses",
        "purchases.json      Every purchase with its items (deleted ones have deletedAt set)",
        "purchases.csv       One row per purchase",
        "items.csv           One row per item",
        "reminders.csv       Scheduled and sent reminders",
        "order_history.csv   What happened to each order and when (from emails or by you)",
        "email_history.csv   Emails we received for you (metadata only; we never keep email content)",
        "connected_email.json  Your connected Gmail and its imports (never the access keys)",
        "",
        "Dates are YYYY-MM-DD; times are UTC (ISO 8601).",
      ].join("\r\n"),
    ),
    "account.json": strToU8(JSON.stringify(account, null, 2)),
    "connected_email.json": strToU8(
      JSON.stringify(
        { connections: connectionRows, imports: jobRows },
        null,
        2,
      ),
    ),
    "purchases.json": strToU8(JSON.stringify(purchasesJson, null, 2)),
    "purchases.csv": strToU8(
      toCsv(purchaseRows, [
        "id",
        "storeName",
        "externalOrderId",
        "source",
        "status",
        "needsReview",
        "orderDate",
        "deliveryDate",
        "currency",
        "totalAmount",
        "returnWindowDays",
        "returnDeadline",
        "returnDeadlineEstimated",
        "nonReturnable",
        "notes",
        "createdAt",
        "deletedAt",
      ]),
    ),
    "items.csv": strToU8(
      toCsv(itemRows, [
        "id",
        "purchaseId",
        "name",
        "quantity",
        "unitPrice",
        "category",
        "serialNumber",
        "warrantyMonths",
        "warrantyStart",
        "warrantyEnd",
        "extendedWarrantyEnd",
        "itemStatus",
        "returnType",
        "returnStage",
        "returnRequestedOn",
        "pickupOn",
        "pickedUpOn",
        "refundStartedOn",
        "refundExpectedBy",
        "refundReceivedOn",
        "refundAmount",
        "replacementShippedOn",
        "replacementDeliveredOn",
        "returnClosedOn",
      ]),
    ),
    "reminders.csv": strToU8(
      toCsv(reminderRows, [
        "purchaseId",
        "itemId",
        "kind",
        "offsetLabel",
        "sendAt",
        "sentAt",
        "channelUsed",
        "cancelledAt",
      ]),
    ),
    "order_history.csv": strToU8(
      toCsv(historyRows, [
        "purchaseId",
        "itemId",
        "occurredOn",
        "kind",
        "source",
        "before",
        "after",
        "createdAt",
      ]),
    ),
    "email_history.csv": strToU8(
      toCsv(emailRows, [
        "receivedAt",
        "fromDomain",
        "emailType",
        "status",
        "purchaseId",
        "source",
      ]),
    ),
  };
  return zipSync(files, { level: 6 });
}

// ---------------------------------------------------------------------------
// EC-ACC-04: delete account
// ---------------------------------------------------------------------------

/**
 * Hard-deletes the user and everything that cascades from them (purchases,
 * items, order history, reminders, emails, push devices, sessions). Forwarding addresses
 * stay as unlinked tombstones so their local parts are never reassigned.
 */
export async function deleteAccount(userId: string): Promise<void> {
  const db = getDb();
  // Tell Google to forget a connected Gmail before the tokens are deleted
  // (best effort: a Google outage never blocks deleting the account).
  await revokeAllForUser(userId);
  await db.transaction(async (tx) => {
    const user = await tx.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { email: true },
    });
    if (!user) return;
    await tx
      .update(forwardingAddresses)
      .set({ active: false, deactivatedAt: new Date() })
      .where(eq(forwardingAddresses.userId, userId));
    await tx
      .delete(verificationTokens)
      .where(eq(verificationTokens.identifier, user.email));
    await tx.delete(users).where(eq(users.id, userId)); // cascades; addresses → user_id null
    await tx
      .insert(auditLog)
      .values({ userId: null, action: "account.delete", meta: null });
  });
}

// ---------------------------------------------------------------------------
// EC-ACC-06: new forwarding address
// ---------------------------------------------------------------------------

/**
 * Retires the current address (it keeps working for 7 days, see
 * receive.ts) and issues a new one. Gmail forwarding must be set up again.
 */
export async function regenerateForwardingAddress(
  userId: string,
): Promise<string> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx
      .update(forwardingAddresses)
      .set({ active: false, deactivatedAt: new Date() })
      .where(
        and(
          eq(forwardingAddresses.userId, userId),
          eq(forwardingAddresses.active, true),
        ),
      );
    await tx
      .update(users)
      .set({
        gmailForwardingVerified: false,
        pendingGmailCode: null,
        pendingGmailCodeExpiresAt: null,
      })
      .where(eq(users.id, userId));
  });
  return ensureForwardingAddress(userId);
}
