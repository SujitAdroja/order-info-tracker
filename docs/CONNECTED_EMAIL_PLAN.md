# KeepTrack — Connected Email Import (Gmail)

Plan and checklist for the optional Gmail connection. Phase 0 (repository inspection) was done on 1 Dec 2026. This file turns the owner's spec into concrete changes for this codebase.

**Legend:** `[x]` done · `[ ]` to do · 🔒 needs the owner's approval before it happens.

---

## 1. Findings from the repository inspection

| Area                    | What exists today                                                                                                                                                                                                                                                                                             | What it means for Gmail import                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry to the pipeline   | `receiveInbound()` stores an `inbound_emails` row: the content (Postmark) or a **pointer** to fetch it (`ResendRef`), encrypted. `processInboundEmail(id)` claims the row, fetches the content in memory, then runs unwrap → classify → extract → `applyOrder()` → `finish()`, which deletes the raw content. | A Gmail message can enter the same way: an `inbound_emails` row with a `GmailRef` pointer. Processing fetches the message from Gmail and runs the **unchanged** pipeline. There's no second order engine. |
| Idempotency             | `inbound_emails.provider_message_id` is unique (`resend:<id>` for Resend).                                                                                                                                                                                                                                    | A Gmail message gets `gmail:<userId>:<googleAccountId>:<messageId>`. A retry or a re-scan inserts nothing new.                                                                                            |
| Retries                 | `/api/cron/retry` re-runs pending/failed rows (backoff 5 / 30 / 120 min, stuck reset at 10 min).                                                                                                                                                                                                              | Gmail rows get retries for free.                                                                                                                                                                          |
| Review, history, export | Review reads `inbound_emails` (reason + encrypted review data). `purchase_events` link to the email. Export lists `inbound_emails`.                                                                                                                                                                           | Imported emails show up in Review, history and export with no changes.                                                                                                                                    |
| Rate limit              | `receiveInbound` pauses a user after **50 emails/hour**, counting every `inbound_emails` row.                                                                                                                                                                                                                 | ⚠ An import would trip it and pause forwarding. The count must cover forwarded emails only (small change to existing code; see §4).                                                                       |
| Encryption              | `lib/crypto.ts`: AES-256-GCM with `DATA_ENCRYPTION_KEY`.                                                                                                                                                                                                                                                      | Reused for the access and refresh tokens.                                                                                                                                                                 |
| Cron                    | `cronAuthorized()` (CRON_SECRET). Vercel Hobby runs one daily cron (cleanup); reminders and retry are called by cron-job.org.                                                                                                                                                                                 | A new `/api/cron/gmail` endpoint, separate from reminders, called by cron-job.org.                                                                                                                        |
| Google                  | `next-auth/providers/google` for **sign-in** only (`AUTH_GOOGLE_ID/SECRET`).                                                                                                                                                                                                                                  | Mailbox access is a separate OAuth flow with its own consent. Signing in with Google never connects Gmail.                                                                                                |
| Gmail filter            | `lib/gmail-filter.ts`: store domains and subject words for auto-forwarding.                                                                                                                                                                                                                                   | Reused as the base of the import search.                                                                                                                                                                  |
| Test stubs              | `RESEND_API_BASE_URL` points to a mock server in Playwright.                                                                                                                                                                                                                                                  | Same pattern: `GOOGLE_OAUTH_BASE_URL` and `GMAIL_API_BASE_URL` stubs, so every test runs without a real Google account.                                                                                   |

## 2. Design decisions (approved by the owner, 1 Dec 2026)

1. **No `processed_emails` table. `inbound_emails` plays that role.** It already has the unique message id, status (parsed / needs_review / ignored / failed), email type, linked purchase, retries, cleanup, Review and export. A second table would duplicate it and split Review. New columns: `source` (`forward` | `gmail`, default `forward`) and `sync_job_id`.
2. **No new npm packages.** Google OAuth and the Gmail REST API are called with `fetch`. The `googleapis` package is about 100 MB and isn't needed.
3. **Content is fetched only when processed.** The row stores the encrypted pointer `{provider: "gmail", connectionId, messageId}`, never the email. The content stays in memory for one run, as with Resend.
4. **Reading a Gmail message:** `messages.get?format=full` walks the MIME parts (`text/html`, `text/plain`, PDF attachments through `attachments.get`, capped in size) into the existing `RawEmail` shape.
5. **Scopes:** `openid email https://www.googleapis.com/auth/gmail.readonly`, `access_type=offline`, PKCE (S256), and a `state` kept in a short-lived encrypted httpOnly cookie.
6. **Background work:** `/api/cron/gmail` advances running imports and enabled syncs within a time budget (~45 s). Creating a job kicks it off at once with `after()`. The progress page polls a status endpoint that only reads.
7. **One Gmail per user:** a partial unique index on `email_connections(user_id) where disconnected_at is null`. Connecting a second account shows "disconnect first".
8. **One active job per connection:** a partial unique index on `email_sync_jobs(connection_id) where status in ('queued','running')`.

## 3. Database migration `0009_email_connections.sql` (🔒 review before applying)

```sql
create table email_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  provider text not null default 'gmail' check (provider in ('gmail')),
  provider_account_id text not null,          -- Google account id (sub)
  email_address text not null,
  encrypted_access_token bytea,
  encrypted_refresh_token bytea,
  token_expires_at timestamptz,
  scopes text not null,
  status text not null default 'connected'
    check (status in ('connected','expired','revoked','disconnected')),
  sync_enabled boolean not null default false, -- off unless the user turns it on
  last_history_id text,
  last_synced_at timestamptz,
  last_sync_status text,                      -- safe code only, never content
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  disconnected_at timestamptz
);
create unique index email_connections_one_active
  on email_connections(user_id) where disconnected_at is null;

create table email_sync_jobs (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references email_connections(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  job_type text not null check (job_type in ('historical','incremental')),
  selected_period text check (selected_period in ('6_months','all')),
  date_from date,
  date_to date,
  status text not null default 'queued' check (status in
    ('queued','running','completed','partially_completed','failed','cancelled')),
  total_candidates integer not null default 0,
  processed_count integer not null default 0,
  imported_count integer not null default 0,   -- orders created
  updated_count integer not null default 0,    -- existing orders updated
  review_count integer not null default 0,
  skipped_count integer not null default 0,
  failed_count integer not null default 0,
  next_page_token text,
  initial_history_id text,
  error_summary text,                          -- safe code only
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index email_sync_jobs_one_active
  on email_sync_jobs(connection_id) where status in ('queued','running');
create index email_sync_jobs_user_idx on email_sync_jobs(user_id);

alter table inbound_emails
  add column source text not null default 'forward'
    check (source in ('forward','gmail')),
  add column sync_job_id uuid references email_sync_jobs(id) on delete set null;
```

Everything is additive: existing rows become `source = 'forward'`, and no existing column changes.

## 4. Changes to existing code (🔒 each is small; listed so nothing changes silently)

| File                                     | Change                                                                                                                                                                       | Effect on today's features                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `lib/ingest/receive.ts`                  | The 50/hour limit counts `source = 'forward'` rows only.                                                                                                                     | None for forwarding (every existing row is `forward`).     |
| `lib/ingest/process.ts`                  | A `GmailRef` branch next to the `ResendRef` branch fetches the message. Everything after it is unchanged.                                                                    | None.                                                      |
| `lib/account.ts`                         | Account deletion revokes the Google token (best effort) before the cascade. Export adds `email_connection.json` (address, status, dates; **no tokens**) and the import jobs. | Deletion and export gain items; nothing is removed.        |
| `lib/env.ts`                             | Optional `GMAIL_OAUTH_CLIENT_ID/SECRET`, `GOOGLE_OAUTH_BASE_URL`, `GMAIL_API_BASE_URL`.                                                                                      | None when unset: the feature is hidden.                    |
| `app/(app)/settings/page.tsx`            | A new "Connected email" card.                                                                                                                                                | Other cards unchanged.                                     |
| `proxy.ts`                               | Protect `/settings/email/*` if new pages are added.                                                                                                                          | None.                                                      |
| Privacy policy, landing, PROJECT_CONTEXT | "No inbox access" becomes "no inbox access **unless you choose to connect Gmail**".                                                                                          | 🔒 Positioning change, needs the owner's wording sign-off. |

## 5. New files

```
lib/email-connections/
  gmail/oauth.ts        authorize URL (PKCE, state), code exchange, refresh, revoke, id_token → account
  gmail/client.ts       fetch wrapper: auth header, token refresh on 401, retry/backoff on 429/5xx, safe error codes
  gmail/messages.ts     list (q, pageToken), get(format=full) → RawEmail, attachments
  gmail/history.ts      history.list since a historyId; expired → explicit "needs recovery"
  gmail/search.ts       candidate query (store domains + order words + after: date)
  tokens.ts             encrypt/decrypt tokens, fresh access token for a connection
  connections.ts        connect (one-account rule), status, disconnect, set sync
  jobs.ts               create import (explicit confirm), run a batch, cancel, counters, summary
  sync.ts               incremental sync for sync-enabled connections, checkpoints
app/api/email-connections/gmail/connect/route.ts    GET → redirect to Google
app/api/email-connections/gmail/callback/route.ts   GET → validate state, store, redirect to settings
app/api/email-imports/[jobId]/route.ts              GET → progress (counts only)
app/api/cron/gmail/route.ts                         CRON_SECRET; advance jobs + syncs
app/actions/email-connections.ts                    disconnect, start import, cancel import, toggle sync, sync now
app/(app)/settings/email/page.tsx                   connect explainer → period choice → progress → summary
components/settings/connected-email-card.tsx
drizzle/0009_email_connections.sql
tests/unit/gmail-*.test.ts, tests/e2e/connected-email.spec.ts, tests/e2e/mock-google.ts
```

## 6. Owner setup outside the code (🔒 external services)

- [ ] 🔒 Approve **Google OAuth + Gmail API** as a new external service.
- [ ] Google Cloud Console: a project (the sign-in project can be reused), **enable the Gmail API**, OAuth consent screen in **Testing** with your own Gmail as a test user, a Web OAuth client with redirect URIs `http://localhost:3000/api/email-connections/gmail/callback` and `https://<prod-host>/api/email-connections/gmail/callback`.
- [ ] Put `GMAIL_OAUTH_CLIENT_ID` / `GMAIL_OAUTH_CLIENT_SECRET` in `.env.local` and Vercel.
- [ ] cron-job.org: a job calling `/api/cron/gmail` every 5–15 min with the cron secret (Phase 2).
- **Know before relying on it:** while the app is in Google's **Testing** mode, refresh tokens for the Gmail scope **expire after 7 days**, so ongoing sync for you would need a reconnect each week. `gmail.readonly` is a **restricted scope**: before anyone else can use it, Google requires app verification and a yearly third-party **security assessment (CASA)**, which is usually paid. That's a Phase 5 release dependency.

---

## 7. Checklist by phase

### Phase 0 — Inspection and design ✅

- [x] Schema and migrations, ingestion interfaces, `applyOrder()` / merge, Review, cron, settings, privacy and retention inspected
- [x] File-by-file plan (§4, §5), migration proposal (§3), OAuth requirements (§6), regression plan (§8)
- [x] 🔒 Owner approved (1 Dec 2026): Google as an external service, `inbound_emails` reuse (no `processed_emails`), migration 0009, the existing-code changes in §4

### Phase 1 — Gmail connection foundation ✅ committed `62fc5ea` (push + prod migration pending)

- [x] Migration 0009 (local), schema + relations in `lib/db/schema.ts`
- [x] Env vars + "feature configured" check; card hidden when not configured
- [x] OAuth: authorize URL with PKCE + state cookie (10 min, httpOnly, encrypted)
- [x] Callback: state check, error/denied handling, code exchange, id_token → account id + email, scopes check (gmail.readonly granted)
- [x] Tokens encrypted at rest; never sent to the browser; never logged
- [x] One-account rule (app check + DB index); a second account → "Disconnect … first"
- [x] Re-connecting the **same** account after expiry/revoke refreshes its tokens
- [x] Connection status: connected / expired / revoked; refresh failure → `expired` with a reconnect button
- [x] Disconnect: stop sync, cancel active jobs, revoke at Google (best effort), delete tokens, mark disconnected; orders kept
- [x] Settings → **Connected email** card: explainer (mailbox-level permission, what's read, retention, optional, disconnect any time), Connect, status, Disconnect
- [x] Google sign-in never connects Gmail: by design, since sign-in uses Auth.js's Google provider (sign-in scopes only), and only the Connected email flow creates an `email_connections` row
- [x] Account deletion revokes and removes the connection; export includes it without tokens
- [x] Audit log entries: `gmail.connect`, `gmail.disconnect`
- [x] Unit tests: state/PKCE, callback errors, token exchange failure, encrypt/decrypt, refresh failure, one-account, disconnect
- [x] Browser test with the mock Google: connect → status shown → disconnect
- [x] Full regression (unit + browser), PROGRESS.md, PROJECT_CONTEXT.md, FEATURES.md
- [x] 🔒 Commit (`62fc5ea`, approved 1 Dec 2026) · [x] owner ran prod migrations 0009 + 0010 · [x] pushed and deployed 2 Dec 2026 (`4f3c8d7`)
- [x] Tried live with the owner's real Gmail (Google Cloud client in Testing mode): connected ✅

### Phase 2 — Historical import ✅ committed and deployed (`4f3c8d7`, 2 Dec 2026); hidden on production until the Gmail env vars are set

Owner decisions (1 Dec 2026): imported orders older than 30 days with no delivery email **count as delivered** (5 days after ordering, or their passed expected date), so they don't sit under "On the way" or trigger "Did it arrive?"; migration **0010** adds `email_sync_jobs.lease_until` (one batch per import at a time).

- [x] After connecting: "Import your past orders" with **Skip for now** (nothing starts by itself)
- [x] Period: **Last 6 months** (default) or **All available history**, with the date range shown, plus an explicit **Start import** confirmation (the server action also requires `confirmed: true`)
- [x] The job records `initial_history_id` (Gmail profile) **before** scanning; saved on the connection when the import ends (for Phase 3/4 sync)
- [x] Candidate search: order words in the subject from any sender (covers known stores and brand stores on their own domains), `after:` date, sent/drafts/chats/spam/trash excluded; paginated, page token saved **in the same transaction as the page**
- [x] **Read oldest first** (Gmail lists newest first): the scan records each email's Gmail arrival time; reading starts only once the whole period is listed, so a confirmation is read before its refund
- [x] Each message → `inbound_emails` row (`source = gmail`, `sync_job_id`, encrypted **pointer only**, set just before reading) → unchanged `processInboundEmail()`
- [x] Gmail `format=full` → `RawEmail` (html, text, PDFs ≤ 5 × 5 MB, headers); charset handling
- [x] Counters derived from the rows (accurate after resumes): found, orders added, orders updated, Review, skipped (not orders / imported before), couldn't be read
- [x] Progress (leave and come back), cancel, summary with a link to Review; "Import again" skips what's already imported
- [x] Old imported orders: counted as delivered at the end of the import (a real delivery email in the same import always wins); history says "Counted as delivered (imported order with no delivery email)"; no delivery-check reminder
- [x] The forwarding rate limit ignores imports (Phase 1); per-email "couldn't read" notices are skipped for imports (the summary covers them); Gmail-forwarding checks don't run on imported mail
- [x] Runs in batches: right after confirming (`after()`), while the progress page is open, and from `/api/cron/gmail` (CRON_SECRET; added to `npm run cron:dev`)
- [x] Cancel and disconnect release emails not read yet, so a later import picks them up; a cancel can't race a page being saved (row lock)
- [x] Tests: unit (query, MIME → RawEmail, charsets, PDFs, retries/backoff, 403 kinds, 404, expired history); browser (period → confirm → summary; oldest-first matching; Review; skipped newsletter; 8-month-old email outside 6 months; assumed delivery + no reminder; re-import adds nothing; pagination at 2 per page; cancel; cron needs its secret; axe light/dark on the import screens)
- [ ] Not tested by a dedicated test yet: an email both forwarded and imported (merge rules by order number prevent a duplicate order); an import of "All available history" end to end
- [ ] 🔒 cron-job.org job for `/api/cron/gmail` (every 5–15 min) once pushed
- [x] Full regression, docs → commit / push (approved)

### Phase 3 — Import hardening ✅ built and tested locally (awaiting commit approval)

- [x] Resume after interruption: the job continues from the saved page token (saved with each page); an email left "processing" by a dead batch is taken again after 10 minutes; temporary failures are retried (backoff 1 min × attempts, up to 4 tries); the job finishes only when nothing is left
- [x] 429 / 5xx / 403-rate-limit retry with backoff inside a batch; if Google stays busy the batch ends and the next one carries on ("Gmail asked us to slow down" in the progress). Pacing: listing reads 10 arrival times at a time, emails are read one by one (well under Gmail's per-user quota)
- [x] Token refresh mid-job; a 401 gets one fresh token. Access removed at Google mid-job → the refresh is refused → connection `expired`, job `failed` ("Gmail access ended… reconnect"), unread emails released for after reconnecting. (A refused refresh used to be retried as a network error: fixed.)
- [x] Race-free hand-off: after reading, a catch-up asks Gmail's change history for messages added since the checkpoint taken at the start, checks each with the same subject filter (personal mail is never recorded), reads the new order emails, and saves the newest checkpoint on the connection for Phase 4. If Gmail has forgotten the checkpoint, it searches since the import started instead (never silently skipped)
- [x] `partially_completed` when some emails couldn't be fetched or read; counts no longer double-count them: "Couldn't be read (in Review)" is separate from "Waiting in Review"
- [x] Cron batches run ≤ 25 s (cron-job.org's free plan waits 30 s); batches started by the page keep 45 s
- [x] Log audit: browser test reads the dev server log after an import and checks no order number, subject, item, sender, Gmail address or token appears
- [x] Tests: unit 16 for Gmail (subject filter, 401 → one refresh, refused refresh not retried, metadata); browser: catch-up (an order arriving mid-import is read, a personal email isn't recorded, checkpoint saved), resume after a dead batch with Google throttling (cron only), access removed mid-import, logs; cancel test made deterministic
- [ ] Full regression + browser tests → 🔒 commit / push

### Phase 4 — Optional ongoing sync ✅ live (`5327ea2`, 2 Dec 2026)

- [x] Switch "Automatically check Gmail for new order updates" (**off by default**), separate from the connection, under Settings → Connected email → New emails; flips at once and is put back if saving fails
- [x] `/api/cron/gmail` queues a check for connections that are on, connected and not checked in 10 minutes (and have nothing running), then advances imports and checks a batch each (≤ 25 s)
- [x] A check = Gmail's change history since the connection's checkpoint (saved by the import's catch-up, or "now" the first time: sync never back-fills), the same subject filter, already-recorded emails skipped, the rest read through the normal pipeline; the checkpoint advances in the same transaction that records what was found
- [x] Gmail forgot the checkpoint → a search of the days since the last check (minus 1 day), deduplicated; `last_sync_status = recovered` and the card says so (never silent)
- [x] "Check now" (works with the switch off; once a minute); "Last checked …: N new orders, N updated, N in Review / nothing new"; "Checking…" while it runs (the page follows it and keeps it moving)
- [x] Turning it off cancels a queued check and stops future ones without disconnecting; disconnecting turns it off; reconnecting starts with it off
- [x] An import and a check never run at once for one mailbox (the unique active-job index); the import screen says "Gmail is busy…" if one is running
- [x] Reminders and retry crons unaffected (separate endpoint; no shared code changed)
- [x] Tests (browser): off by default and not scheduled; on → first check sets the checkpoint without back-filling; a new order email read once (second check finds nothing); off → not read, still connected; Check now with it off; forgotten checkpoint recovered and reported; disconnect/reconnect leaves it off; axe light/dark on the card
- [ ] 🔒 cron-job.org job for `/api/cron/gmail` (see §6; needed for automatic checks to happen) → 🔒 commit / push
- Known limit: while the Google app is in Testing mode, Google ends access after 7 days, so automatic checks stop weekly until you reconnect (Phase 5: verification)

### Phase 5 — Production readiness (before anyone else uses it)

- [x] Privacy policy updated and signed off by the owner (2 Dec 2026): optional Gmail section (read-only permission and why it's mailbox-level, what's read and when, what's kept, encrypted keys, automatic checking off by default, disconnect and revoke, imported orders kept, no human reading), Google's **Limited Use** statement linking the API Services User Data Policy, Google listed among the services, "What we store", "Your choices" and account deletion updated
- [x] Terms: Gmail import mentioned; connect only your own Gmail
- [x] Landing page and Settings: "never access your inbox" claims changed to "inbox access only if you choose" (hero chip, privacy list, FAQ); the Gmail auto-forward card now says forwarding never gives inbox access
- [x] 🔒 Owner signed off the wording (2 Dec 2026)
- [ ] A contact email (`CONTACT_EMAIL`) for the policy and for Google's verification form
- [ ] 🔒 Before Google verification: a home page and privacy policy on a domain you own (Google checks domain ownership), app logo, and a demo video of the Gmail permission in use
- [ ] 🔒 Google OAuth verification; restricted-scope compliance; CASA security assessment
- [x] Encryption key changes: the app reads with `DATA_ENCRYPTION_KEY` or `DATA_ENCRYPTION_KEY_PREVIOUS` during a change; `scripts/rotate-encryption-key.ts` re-encrypts Gmail keys, waiting emails and Review data (dry run by default, counts only, safe to rerun); steps in `docs/OPERATIONS.md` §3; unit-tested, dry-run locally, full browser suite passed (86 / 0 failed)
- [ ] Production callback URL and env vars verified
- [x] Background job failures visible (import summary, sync status, safe error codes); recovery steps written down in `docs/OPERATIONS.md` §1–2 (cron jobs, stuck imports, job queries without content, nudging and stopping a job)
- [ ] Account deletion + token revocation verified on production: covered by an automated test; on production, the owner can check the same revoke via Disconnect (`docs/OPERATIONS.md` §4). Deleting a second account on production needs sign-in emails to other addresses (own domain)
- [ ] Full end-to-end regression on production

## 8. Regression plan (run after every phase)

- Unit (Vitest, 334 today) and browser (Playwright, phone and desktop), all passing with the feature **not configured** and **configured with mocks**.
- Specifically re-checked: forwarding via Resend (signed webhook, dedupe, rate limit), Postmark format, Gmail-filter setup page and forwarding confirmation, manual add, screenshot/PDF upload, matching and merge rules (older emails don't move orders back, user edits protected), Review actions, item journeys, reminders and push/email fallback, export, account deletion, light/dark a11y.

## 9. Known limits (accepted for the first version)

- Gmail search narrows candidates but is not exhaustive. Orders from stores outside the list with unusual subjects may be missed (they can still be forwarded).
- An email both forwarded and imported is read twice. Merge rules prevent a duplicate order, but the order's history may show "matched from an email" twice.
- One Gmail account per user; no Outlook / IMAP.
- AI reading stays off; everything uses the rule-based reader.
