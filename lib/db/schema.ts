import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AdapterAccountType } from "next-auth/adapters";
// Relative import: drizzle-kit loads this file outside Next's path aliases.
import {
  CATEGORIES,
  RETURN_STAGES,
  RETURN_TYPES,
  RETURN_WINDOW_SOURCES,
  SHIPPING_STATUSES,
} from "../purchases/constants";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Builds a `col IN ('a','b')` check from a readonly tuple. */
const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} in (${values.map((v) => `'${v}'`).join(", ")})`);

// ---------------------------------------------------------------------------
// Enumerations (kept as text + CHECK so adding values is a cheap migration)
// ---------------------------------------------------------------------------

/** Where an inbound email came from: forwarded to us, or read from a connected Gmail. */
export const INBOUND_SOURCES = ["forward", "gmail"] as const;
export type InboundSource = (typeof INBOUND_SOURCES)[number];

export const EMAIL_PROVIDERS = ["gmail"] as const;
export const EMAIL_CONNECTION_STATUSES = [
  "connected",
  "expired", // refresh failed: the user must reconnect
  "revoked", // access removed at Google
  "disconnected",
] as const;
export type EmailConnectionStatus = (typeof EMAIL_CONNECTION_STATUSES)[number];
export const SYNC_JOB_TYPES = ["historical", "incremental"] as const;
export const IMPORT_PERIODS = ["6_months", "all"] as const;
export type ImportPeriod = (typeof IMPORT_PERIODS)[number];
export const SYNC_JOB_STATUSES = [
  "queued",
  "running",
  "completed",
  "partially_completed",
  "failed",
  "cancelled",
] as const;
export type SyncJobStatus = (typeof SYNC_JOB_STATUSES)[number];

export const INBOUND_STATUSES = [
  "pending",
  "processing",
  "parsed",
  "needs_review",
  "ignored",
  "failed",
] as const;
/**
 * Why an email needs the user (only these; a known order with gaps is saved
 * and its uncertain fields flagged instead).
 */
export const EMAIL_REVIEW_REASONS = [
  /** A return/refund/cancel email for an order we don't have. */
  "unmatched_order",
  /** It fits more than one order; we never guess. */
  "ambiguous_order_match",
  /** No order number, items or amount to tell which order it is. */
  "insufficient_order_identity",
  /** Couldn't be read at all (images only, fetch or parse failure). */
  "critical_extraction_failure",
] as const;
export type EmailReviewReason = (typeof EMAIL_REVIEW_REASONS)[number];
export const RETURN_FROM = ["delivery", "order"] as const;

export const PURCHASE_SOURCES = [
  "email",
  "receipt_image",
  "receipt_pdf",
  "manual",
] as const;
export const PURCHASE_STATUSES = [
  "active",
  "returned",
  "kept",
  "cancelled",
  "expired",
] as const;
export const ITEM_STATUSES = [
  "active",
  "returned",
  "kept",
  "cancelled",
] as const;
export const DOCUMENT_KINDS = [
  "receipt",
  "invoice",
  "warranty_card",
  "other",
] as const;
export const REMINDER_KINDS = [
  "return",
  "warranty",
  "claim_followup",
  "review_needed",
  "delivery_check",
  "pickup_check",
  "refund_check",
] as const;
export const CLAIM_STATUSES = [
  "draft",
  "sent",
  "in_progress",
  "resolved",
  "rejected",
] as const;

// ---------------------------------------------------------------------------
// Users + Auth.js tables
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  // Auth.js adapter fields
  name: text("name"),
  emailVerified: timestamp("email_verified", { withTimezone: true }),
  image: text("image"),
  // App fields
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  /** False until the browser reports its timezone after first login. */
  timezoneDetected: boolean("timezone_detected").notNull().default(false),
  country: text("country"),
  defaultCurrency: text("default_currency").notNull().default("INR"),
  reminderHour: smallint("reminder_hour").notNull().default(10),
  emailRemindersEnabled: boolean("email_reminders_enabled")
    .notNull()
    .default(true),
  pushEnabled: boolean("push_enabled").notNull().default(false),
  gmailForwardingVerified: boolean("gmail_forwarding_verified")
    .notNull()
    .default(false),
  /** Section 6.2 step 1: Gmail forwarding confirmation code, expires in 7 days. */
  pendingGmailCode: text("pending_gmail_code"),
  pendingGmailCodeExpiresAt: timestamp("pending_gmail_code_expires_at", {
    withTimezone: true,
  }),
  createdAt: createdAt(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const accounts = pgTable(
  "accounts",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<AdapterAccountType>().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.providerAccountId] }),
    index("accounts_user_id_idx").on(t.userId),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    sessionToken: text("session_token").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ---------------------------------------------------------------------------
// Forwarding
// ---------------------------------------------------------------------------

export const forwardingAddresses = pgTable(
  "forwarding_addresses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Null once the account is deleted: the row stays as a tombstone so the
    // local part is never reassigned (EC-ACC-04), with no link to the person.
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Unique forever: local parts are never reassigned (EC-ACC-04).
    localPart: text("local_part").notNull().unique(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  },
  (t) => [
    index("forwarding_addresses_user_id_idx").on(t.userId),
    // At most one active address per user.
    uniqueIndex("forwarding_addresses_one_active_per_user")
      .on(t.userId)
      .where(sql`${t.active}`),
  ],
);

export const trustedSenders = pgTable(
  "trusted_senders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    verified: boolean("verified").notNull().default(false),
  },
  (t) => [uniqueIndex("trusted_senders_user_email").on(t.userId, t.email)],
);

export const inboundEmails = pgTable(
  "inbound_emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    providerMessageId: text("provider_message_id").unique(),
    fromDomain: text("from_domain"),
    subjectHash: text("subject_hash"),
    rawEncrypted: bytea("raw_encrypted"),
    status: text("status", { enum: INBOUND_STATUSES })
      .notNull()
      .default("pending"),
    emailType: text("email_type"),
    attempts: smallint("attempts").notNull().default(0),
    errorCode: text("error_code"),
    /** Set when the LLM fallback ran; counted for the Section 6.3 cost caps. */
    llmParsedAt: timestamp("llm_parsed_at", { withTimezone: true }),
    /** Why the user must look at this email; shown under Review. */
    reviewReason: text("review_reason", { enum: EMAIL_REVIEW_REASONS }),
    /**
     * What we read from the email (orders, store, candidate purchases),
     * encrypted. Kept for Review after the raw email is deleted; cleared once
     * the email is resolved or after 30 days.
     */
    reviewData: bytea("review_data"),
    purchaseId: uuid("purchase_id").references(() => purchases.id, {
      onDelete: "set null",
    }),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    /** forward (our address) or gmail (a connected mailbox). */
    source: text("source", { enum: INBOUND_SOURCES })
      .notNull()
      .default("forward"),
    /** The Gmail import or sync run that found it. */
    syncJobId: uuid("sync_job_id").references(() => emailSyncJobs.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    check("inbound_emails_status_check", inList("status", INBOUND_STATUSES)),
    check("inbound_emails_source_check", inList("source", INBOUND_SOURCES)),
    index("inbound_emails_sync_job_id_idx")
      .on(t.syncJobId)
      .where(sql`${t.syncJobId} is not null`),
    check(
      "inbound_emails_review_reason_check",
      sql`review_reason is null or ${inList("review_reason", EMAIL_REVIEW_REASONS)}`,
    ),
    index("inbound_emails_user_id_idx").on(t.userId),
    index("inbound_emails_status_idx").on(t.status),
    index("inbound_emails_llm_parsed_at_idx")
      .on(t.llmParsedAt)
      .where(sql`${t.llmParsedAt} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Stores + policies
// ---------------------------------------------------------------------------

export const stores = pgTable(
  "stores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    country: text("country"),
    senderDomains: text("sender_domains")
      .array()
      .notNull()
      .default(sql`'{}'`),
    defaultReturnDays: integer("default_return_days"),
    returnFrom: text("return_from", { enum: RETURN_FROM })
      .notNull()
      .default("delivery"),
    policyUrl: text("policy_url"),
    policyVerifiedAt: date("policy_verified_at"),
  },
  () => [check("stores_return_from_check", inList("return_from", RETURN_FROM))],
);

export const storeCategoryPolicies = pgTable(
  "store_category_policies",
  {
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    returnDays: integer("return_days"),
    nonReturnable: boolean("non_returnable").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.storeId, t.category] })],
);

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

export const purchases = pgTable(
  "purchases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, {
      onDelete: "set null",
    }),
    storeName: text("store_name").notNull(),
    externalOrderId: text("external_order_id"),
    source: text("source", { enum: PURCHASE_SOURCES }).notNull(),
    status: text("status", { enum: PURCHASE_STATUSES })
      .notNull()
      .default("active"),
    needsReview: boolean("needs_review").notNull().default(false),
    /** Why it needs review: low_confidence, no_items, unknown_return_window, … */
    reviewReasons: text("review_reasons")
      .array()
      .notNull()
      .default(sql`'{}'`),
    parseConfidence: real("parse_confidence"),
    orderDate: date("order_date").notNull(),
    /** No order date in the email: the email's date stands in for it. */
    orderDateEstimated: boolean("order_date_estimated")
      .notNull()
      .default(false),
    deliveryDate: date("delivery_date"),
    /** Order tracking stage until delivered (then delivery_date is actual). */
    shippingStatus: text("shipping_status", { enum: SHIPPING_STATUSES })
      .notNull()
      .default("ordered"),
    deliveryDateEstimated: boolean("delivery_date_estimated")
      .notNull()
      .default(false),
    /** Timeline dates for the order stages (null for orders before 2026-11-30). */
    shippedOn: date("shipped_on"),
    outForDeliveryOn: date("out_for_delivery_on"),
    currency: text("currency"),
    totalAmount: numeric("total_amount", { precision: 12, scale: 2 }),
    returnWindowDays: integer("return_window_days"),
    /** Where return_window_days came from (Section 8 priority): user > email > category > store. */
    returnWindowSource: text("return_window_source", {
      enum: RETURN_WINDOW_SOURCES,
    }),
    returnDeadline: date("return_deadline"),
    returnDeadlineEstimated: boolean("return_deadline_estimated")
      .notNull()
      .default(false),
    nonReturnable: boolean("non_returnable").notNull().default(false),
    notes: text("notes"),
    /** Section 6.4 / EC-DATE-10: fields the user edited; never overwritten by email. */
    userEditedFields: text("user_edited_fields")
      .array()
      .notNull()
      .default(sql`'{}'`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check("purchases_source_check", inList("source", PURCHASE_SOURCES)),
    check("purchases_status_check", inList("status", PURCHASE_STATUSES)),
    check(
      "purchases_shipping_status_check",
      inList("shipping_status", SHIPPING_STATUSES),
    ),
    check(
      "purchases_return_window_source_check",
      sql`return_window_source is null or ${inList("return_window_source", RETURN_WINDOW_SOURCES)}`,
    ),
    index("purchases_user_id_idx").on(t.userId),
    // Section 6.4 dedupe key: (user, store_id or normalized store_name, order id).
    uniqueIndex("purchases_user_store_order_unique")
      .on(
        t.userId,
        sql`coalesce(${t.storeId}::text, lower(${t.storeName}))`,
        t.externalOrderId,
      )
      .where(sql`${t.externalOrderId} is not null and ${t.deletedAt} is null`),
  ],
);

export const purchaseItems = pgTable(
  "purchase_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    purchaseId: uuid("purchase_id")
      .notNull()
      .references(() => purchases.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    quantity: integer("quantity").notNull().default(1),
    unitPrice: numeric("unit_price", { precision: 12, scale: 2 }),
    category: text("category", { enum: CATEGORIES }),
    serialNumber: text("serial_number"),
    warrantyMonths: integer("warranty_months"),
    warrantyStart: date("warranty_start"),
    warrantyEnd: date("warranty_end"),
    extendedWarrantyEnd: date("extended_warranty_end"),
    itemStatus: text("item_status", { enum: ITEM_STATUSES })
      .notNull()
      .default("active"),
    // Return / refund / replacement journey (lib/purchases/journey.ts).
    returnType: text("return_type", { enum: RETURN_TYPES }),
    returnStage: text("return_stage", { enum: RETURN_STAGES }),
    returnRequestedOn: date("return_requested_on"),
    pickupOn: date("pickup_on"),
    pickedUpOn: date("picked_up_on"),
    refundStartedOn: date("refund_started_on"),
    refundExpectedBy: date("refund_expected_by"),
    refundReceivedOn: date("refund_received_on"),
    refundAmount: numeric("refund_amount", { precision: 12, scale: 2 }),
    replacementShippedOn: date("replacement_shipped_on"),
    /** A delivered replacement restarts this item's return window. */
    replacementDeliveredOn: date("replacement_delivered_on"),
    /** When a return was rejected by the store or called off. */
    returnClosedOn: date("return_closed_on"),
  },
  (t) => [
    check("purchase_items_status_check", inList("item_status", ITEM_STATUSES)),
    check(
      "purchase_items_return_type_check",
      sql`return_type is null or ${inList("return_type", RETURN_TYPES)}`,
    ),
    check(
      "purchase_items_return_stage_check",
      sql`return_stage is null or ${inList("return_stage", RETURN_STAGES)}`,
    ),
    check(
      "purchase_items_category_check",
      sql`category is null or ${inList("category", CATEGORIES)}`,
    ),
    index("purchase_items_purchase_id_idx").on(t.purchaseId),
  ],
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purchaseId: uuid("purchase_id").references(() => purchases.id, {
      onDelete: "set null",
    }),
    kind: text("kind", { enum: DOCUMENT_KINDS }).notNull(),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("documents_kind_check", inList("kind", DOCUMENT_KINDS)),
    index("documents_user_id_idx").on(t.userId),
    index("documents_purchase_id_idx").on(t.purchaseId),
  ],
);

// ---------------------------------------------------------------------------
// Reminders + push
// ---------------------------------------------------------------------------

export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purchaseId: uuid("purchase_id")
      .notNull()
      .references(() => purchases.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").references(() => purchaseItems.id, {
      onDelete: "cascade",
    }),
    kind: text("kind", { enum: REMINDER_KINDS }).notNull(),
    offsetLabel: text("offset_label").notNull(),
    sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    channelUsed: text("channel_used", { enum: ["push", "email"] }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (t) => [
    check("reminders_kind_check", inList("kind", REMINDER_KINDS)),
    check(
      "reminders_channel_check",
      sql`channel_used is null or channel_used in ('push', 'email')`,
    ),
    // item_id is null for purchase-level reminders; NULLS NOT DISTINCT keeps them unique.
    unique("reminders_unique")
      .on(t.purchaseId, t.itemId, t.kind, t.offsetLabel)
      .nullsNotDistinct(),
    index("reminders_due_idx")
      .on(t.sendAt)
      .where(sql`${t.sentAt} is null and ${t.cancelledAt} is null`),
  ],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    failedCount: integer("failed_count").notNull().default(0),
  },
  (t) => [index("push_subscriptions_user_id_idx").on(t.userId)],
);

// ---------------------------------------------------------------------------
// Claims + audit
// ---------------------------------------------------------------------------

export const claims = pgTable(
  "claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purchaseId: uuid("purchase_id")
      .notNull()
      .references(() => purchases.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").references(() => purchaseItems.id, {
      onDelete: "cascade",
    }),
    issueType: text("issue_type").notNull(),
    description: text("description"),
    status: text("status", { enum: CLAIM_STATUSES }).notNull().default("draft"),
    draftSubject: text("draft_subject"),
    draftBody: text("draft_body"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("claims_status_check", inList("status", CLAIM_STATUSES)),
    index("claims_user_id_idx").on(t.userId),
  ],
);

export const claimEvents = pgTable(
  "claim_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    claimId: uuid("claim_id")
      .notNull()
      .references(() => claims.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("claim_events_claim_id_idx").on(t.claimId)],
);

/** Kinds of things worth remembering in an order's history. */
export const PURCHASE_EVENT_KINDS = [
  "created",
  /** Shipped / out for delivery (or back to "not delivered yet"). */
  "fulfillment",
  "delivered",
  /** A return / refund / replacement / keep step on an item. */
  "return",
  /** The user edited details (which fields). */
  "edited",
  /** An email from Review was attached to this order. */
  "email_matched",
] as const;
export type PurchaseEventKind = (typeof PURCHASE_EVENT_KINDS)[number];
export const EVENT_SOURCES = ["email", "user"] as const;

/** An order's history: what changed, when, and whether an email or the user did it. */
export const purchaseEvents = pgTable(
  "purchase_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purchaseId: uuid("purchase_id")
      .notNull()
      .references(() => purchases.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").references(() => purchaseItems.id, {
      onDelete: "set null",
    }),
    inboundEmailId: uuid("inbound_email_id").references(
      () => inboundEmails.id,
      { onDelete: "set null" },
    ),
    kind: text("kind", { enum: PURCHASE_EVENT_KINDS }).notNull(),
    source: text("source", { enum: EVENT_SOURCES }).notNull(),
    /** The day it happened (an email's date, or the date the user gave). */
    occurredOn: date("occurred_on").notNull(),
    /** Previous and new value (a stage, a step, a date or edited fields). */
    before: text("before"),
    after: text("after"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("purchase_events_kind_check", inList("kind", PURCHASE_EVENT_KINDS)),
    check("purchase_events_source_check", inList("source", EVENT_SOURCES)),
    index("purchase_events_purchase_id_idx").on(t.purchaseId, t.createdAt),
    index("purchase_events_user_id_idx").on(t.userId),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Set null on account deletion: the event stays, the link to the person doesn't.
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_user_id_idx").on(t.userId)],
);

/**
 * EC-SEC-04: fixed-window counters (sign-in emails, code attempts, exports,
 * address changes). Keys never contain raw emails or IPs — they're hashed.
 */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  count: integer("count").notNull(),
});

// ---------------------------------------------------------------------------
// Phase 7E: AI shadow mode (docs/AI_EMAIL_PROGRESS.md)
// ---------------------------------------------------------------------------

export const AI_SHADOW_OUTCOMES = ["ignore", "process", "review"] as const;

/**
 * What the AI would have done with an email while EMAIL_AI_SHADOW=true, next
 * to what the rules did. Never changes the outcome. No email content, order
 * numbers or amounts: only categories, outcomes and yes/no comparisons.
 * Deleted after 30 days by the daily cleanup.
 */
export const emailAiShadow = pgTable(
  "email_ai_shadow",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    inboundEmailId: uuid("inbound_email_id")
      .notNull()
      .unique()
      .references(() => inboundEmails.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    ms: integer("ms").notNull(),
    /** null when the AI answered; else its error code (llm_timeout…). */
    errorCode: text("error_code"),
    aiCategory: text("ai_category"),
    aiConfidence: real("ai_confidence"),
    aiOutcome: text("ai_outcome", { enum: AI_SHADOW_OUTCOMES }),
    aiOrderCount: smallint("ai_order_count"),
    rulesType: text("rules_type").notNull(),
    rulesOutcome: text("rules_outcome", { enum: AI_SHADOW_OUTCOMES }).notNull(),
    aiFoundOrderNumber: boolean("ai_found_order_number"),
    rulesFoundOrderNumber: boolean("rules_found_order_number").notNull(),
    /** Both found one: the same? null when either didn't. */
    orderNumberAgrees: boolean("order_number_agrees"),
    /** Both found a total: the same (within 1)? null when either didn't. */
    totalAgrees: boolean("total_agrees"),
  },
  (t) => [
    check(
      "email_ai_shadow_ai_outcome_check",
      sql`ai_outcome is null or ${inList("ai_outcome", AI_SHADOW_OUTCOMES)}`,
    ),
    check(
      "email_ai_shadow_rules_outcome_check",
      inList("rules_outcome", AI_SHADOW_OUTCOMES),
    ),
    index("email_ai_shadow_created_at_idx").on(t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Connected email (Gmail): optional, one account per user
// ---------------------------------------------------------------------------

export const emailConnections = pgTable(
  "email_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: EMAIL_PROVIDERS })
      .notNull()
      .default("gmail"),
    /** The Google account id (`sub`), stable across address changes. */
    providerAccountId: text("provider_account_id").notNull(),
    emailAddress: text("email_address").notNull(),
    /** AES-256-GCM; deleted on disconnect. Never sent to the browser. */
    encryptedAccessToken: bytea("encrypted_access_token"),
    encryptedRefreshToken: bytea("encrypted_refresh_token"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    scopes: text("scopes").notNull(),
    status: text("status", { enum: EMAIL_CONNECTION_STATUSES })
      .notNull()
      .default("connected"),
    /** Ongoing sync is opt-in. */
    syncEnabled: boolean("sync_enabled").notNull().default(false),
    lastHistoryId: text("last_history_id"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    /** A safe code only (never email content). */
    lastSyncStatus: text("last_sync_status"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "email_connections_provider_check",
      inList("provider", EMAIL_PROVIDERS),
    ),
    check(
      "email_connections_status_check",
      inList("status", EMAIL_CONNECTION_STATUSES),
    ),
    // One connected mailbox per user; disconnected rows stay for the record.
    uniqueIndex("email_connections_one_active_idx")
      .on(t.userId)
      .where(sql`${t.disconnectedAt} is null`),
  ],
);

export const emailSyncJobs = pgTable(
  "email_sync_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => emailConnections.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobType: text("job_type", { enum: SYNC_JOB_TYPES }).notNull(),
    selectedPeriod: text("selected_period", { enum: IMPORT_PERIODS }),
    dateFrom: date("date_from"),
    dateTo: date("date_to"),
    status: text("status", { enum: SYNC_JOB_STATUSES })
      .notNull()
      .default("queued"),
    totalCandidates: integer("total_candidates").notNull().default(0),
    processedCount: integer("processed_count").notNull().default(0),
    /** Orders created. */
    importedCount: integer("imported_count").notNull().default(0),
    /** Existing orders updated. */
    updatedCount: integer("updated_count").notNull().default(0),
    reviewCount: integer("review_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    nextPageToken: text("next_page_token"),
    initialHistoryId: text("initial_history_id"),
    /** Whoever runs the next batch holds this until it's done (or it lapses). */
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** A safe code only (never email content or credentials). */
    errorSummary: text("error_summary"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("email_sync_jobs_type_check", inList("job_type", SYNC_JOB_TYPES)),
    check(
      "email_sync_jobs_period_check",
      sql`selected_period is null or ${inList("selected_period", IMPORT_PERIODS)}`,
    ),
    check("email_sync_jobs_status_check", inList("status", SYNC_JOB_STATUSES)),
    // Never two imports or syncs at once for one mailbox.
    uniqueIndex("email_sync_jobs_one_active_idx")
      .on(t.connectionId)
      .where(sql`${t.status} in ('queued', 'running')`),
    index("email_sync_jobs_user_id_idx").on(t.userId),
  ],
);

// ---------------------------------------------------------------------------
// Relations (for nested `with` queries)
// ---------------------------------------------------------------------------

export const storesRelations = relations(stores, ({ many }) => ({
  categoryPolicies: many(storeCategoryPolicies),
  purchases: many(purchases),
}));

export const storeCategoryPoliciesRelations = relations(
  storeCategoryPolicies,
  ({ one }) => ({
    store: one(stores, {
      fields: [storeCategoryPolicies.storeId],
      references: [stores.id],
    }),
  }),
);

export const purchasesRelations = relations(purchases, ({ one, many }) => ({
  store: one(stores, { fields: [purchases.storeId], references: [stores.id] }),
  items: many(purchaseItems),
  events: many(purchaseEvents),
}));

export const purchaseEventsRelations = relations(purchaseEvents, ({ one }) => ({
  purchase: one(purchases, {
    fields: [purchaseEvents.purchaseId],
    references: [purchases.id],
  }),
}));

export const purchaseItemsRelations = relations(purchaseItems, ({ one }) => ({
  purchase: one(purchases, {
    fields: [purchaseItems.purchaseId],
    references: [purchases.id],
  }),
}));

export const emailConnectionsRelations = relations(
  emailConnections,
  ({ many }) => ({ jobs: many(emailSyncJobs) }),
);

export const emailSyncJobsRelations = relations(emailSyncJobs, ({ one }) => ({
  connection: one(emailConnections, {
    fields: [emailSyncJobs.connectionId],
    references: [emailConnections.id],
  }),
}));
