# KeepTrack — system design concepts

The system design concepts KeepTrack uses, grouped by area, with the files where each one lives. Taken from `PROJECT_CONTEXT.md`, `OPERATIONS.md`, `CONNECTED_EMAIL_PLAN.md` and the code. State as of 3 Dec 2026.

---

## 1. Architecture style

- **Modular monolith:** one Next.js app (App Router) holds the UI, the API routes and the background jobs. There are no microservices.
- **Serverless deployment:** runs on Vercel functions with a managed Postgres database (Neon) and a hosted email service (Resend).
- **Server-first rendering:** server components and server actions, plus partial prerendering (Cache Components).
- **Service layer:** all writes go through [`lib/purchases/service.ts`](../lib/purchases/service.ts), so pages never write to the database directly.
- **Pure logic kept separate from side effects:** the decision logic lives in small pure modules: [`merge.ts`](../lib/ingest/merge.ts) (plan create/update/review), [`journey.ts`](../lib/purchases/journey.ts), [`compute.ts`](../lib/deadlines/compute.ts) and [`schedule.ts`](../lib/reminders/schedule.ts). Database writes and other side effects happen in separate code, so the logic is easy to test.
- **Progressive Web App:** installable, with a service worker, push notifications and an Android share target. There is no native app.

## 2. Event-driven and asynchronous processing

- **Webhook ingestion:** Resend calls `POST /api/inbound/email`. The route checks the signature, stores the email and returns quickly. Processing happens afterwards via `after()` ([`route.ts`](../app/api/inbound/email/route.ts)).
- **Pipeline:** each email goes through unwrap forward → HTML to text → match the store → classify → extract → merge → write ([`process.ts`](../lib/ingest/process.ts)).
- **Database as a job queue:** `inbound_emails` and `email_sync_jobs` rows carry statuses (`pending / processing / parsed / needs_review / failed`). There is no separate message broker.
- **Retry worker:** `/api/cron/retry` runs every 5 minutes and picks up emails that failed.
- **Scheduled jobs:** reminders every 15 minutes, retries every 5, Gmail every 10, cleanup daily. Vercel's free plan allows only one cron job, so the rest are triggered by cron-job.org.
- **Claim-check pattern for Gmail:** the database stores only a pointer (`source = gmail`). The email content is fetched when it's processed.
- **One pipeline for every input:** Gmail import, forwarded email and the retry worker all go through the same matching and merge rules.

## 3. Concurrency and consistency

- **Row locking with `FOR UPDATE SKIP LOCKED`:** two overlapping reminder runs never send the same reminder twice ([`lib/reminders/send.ts`](../lib/reminders/send.ts)).
- **Leases:** an import batch claims its job atomically for 90 seconds. If the batch dies, the job is picked up again after that ([`lib/email-connections/import.ts`](../lib/email-connections/import.ts)).
- **Atomic claim of a single row:** retry and import can't process the same email twice.
- **Transactions:** a purchase, its items, the item steps and the history events are written in one transaction.
- **Unique indexes enforce rules in the database itself:** one order per user + store + order number, one active Gmail connection, one active sync job per connection, one active forwarding address, and unique reminders ([`lib/db/schema.ts`](../lib/db/schema.ts)).
- **Updates only move forward:** an older email never moves an order backwards.
- **Fields the user edited win** (`user_edited_fields`): emails never overwrite them.

## 4. Idempotency and deduplication

- Emails are deduplicated by the provider's message ID (`provider_message_id` is unique).
- Reminders are deduplicated by a label per purchase.
- Gmail import is safe to run again: nothing is read twice.
- Stopped imports carry on from where they left off (checkpoint / page token).

## 5. Incremental sync and checkpoints

- **Change-history sync:** Gmail sync reads only changes since the saved `historyId`. It never re-reads the whole inbox.
- **Fallback when the checkpoint is gone:** if Gmail has forgotten the checkpoint, a short search of recent days replaces it.
- **Page-token checkpoint:** a long import picks up from its last page.
- **Oldest first:** imports read the oldest emails first, so an order's history builds up in the right order.
- **Batches with a time budget:** a batch stops after 45 seconds, or 25 seconds when the cron job starts it (cron-job.org waits only 30).

## 6. Reliability and resilience

- **Retry with error types:** Gmail throttling is retried on the next batch, while access removed at Google stops the import.
- **Recovery from failures:** a batch that died mid-email releases it for a later batch.
- **Graceful degradation:** if push fails, the reminder goes by email.
- **Fallback chain for reading emails:** store template → AI (off) → rule-based generic extractor.
- **Human review instead of guessing:** an email that doesn't fit an order safely goes to the Review tab. It is never merged automatically.
- **Self-healing cleanup:** the daily job recomputes open purchases and clears stale data.

## 7. Security

- **Encryption at rest:** AES-256-GCM for raw emails, OAuth tokens and Review data ([`lib/crypto.ts`](../lib/crypto.ts)).
- **Key rotation:** `DATA_ENCRYPTION_KEY_PREVIOUS` plus [`scripts/rotate-encryption-key.ts`](../scripts/rotate-encryption-key.ts).
- **Webhook signature checks:** Svix/HMAC with constant-time comparison (`timingSafeEqual`).
- **Rate limiting:** fixed windows stored in Postgres, with hashed keys so no raw emails or IP addresses are kept ([`lib/rate-limit.ts`](../lib/rate-limit.ts)).
- **Authenticated cron endpoints:** they require `CRON_SECRET` as a bearer token.
- **OAuth least privilege:** Gmail access is `gmail.readonly`, and access is revoked on disconnect and on account deletion.
- **Safe redirects:** [`lib/safe-redirect.ts`](../lib/safe-redirect.ts) prevents open redirects.
- **Audit log** table.

## 8. Privacy by design

- **Data minimisation:** subjects are stored only as a hash, raw emails are deleted within 24 hours, and Review data expires after 30 days.
- **Redaction:** personal details are removed before any AI call ([`lib/ingest/redact.ts`](../lib/ingest/redact.ts)).
- **Logs carry no email content:** a test enforces this.
- **User data rights:** export everything (JSON + CSV zip) or delete the account completely.
- **On-device processing:** screenshot OCR runs in the browser (tesseract.js), so images never reach the server.

## 9. Data modelling

- Relational schema in Postgres with Drizzle ORM and versioned SQL migrations.
- **State machines:**
  - orders: `ordered → shipped → out_for_delivery → delivered`
  - item returns: `requested → pickup_scheduled → picked_up → refund_started → refunded`, or the replacement path
- **Event log** (`purchase_events`): records before → after, the source and the date for every change.
- **Soft delete** on purchases; retired forwarding addresses are never reused.
- **Precedence rules for return policies:** user → email → store category → store default → 7-day estimate.

## 10. Cost and scalability limits

- Runs entirely on free tiers (Vercel Hobby, Neon, Resend, cron-job.org).
- The AI fallback has daily per-user and global cost caps, and is off by default.
- Feature flags turn features off without code changes (`FEATURES.warranty`, Gmail hidden until its keys are set).
- Configuration comes from environment variables, checked by zod ([`lib/env.ts`](../lib/env.ts)). For example, `siteUrl()` comes from `AUTH_URL`, so moving to an own domain needs no code change.

## 11. Operations and delivery

- Continuous deployment: a push to `main` deploys automatically, and production migrations run before the push.
- **Test pyramid:** 374 unit tests (Vitest) plus 150 browser tests (Playwright) with mock Google and Resend servers and accessibility checks.
- **Runbooks:** [`OPERATIONS.md`](OPERATIONS.md) has SQL that shows statuses and counts only, never email content.
- **Gaps already known:** no error tracking (Sentry is suggested and needs approval) and no metrics (parse success rate, Review rate, reminder delivery).

---

## Further reading

- [`CONNECTED_EMAIL_PLAN.md`](CONNECTED_EMAIL_PLAN.md): leases, checkpoints and sync in depth.
- [`OPERATIONS.md`](OPERATIONS.md): cron jobs, stuck jobs, key rotation.
- [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md): the edge-case IDs (e.g. `EC-SEC-04`) referenced in the code.
