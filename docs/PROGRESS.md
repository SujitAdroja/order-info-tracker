# Progress

## Phase 1 — Foundation ✅

**Acceptance:** user can sign up, log in, and see their forwarding address on Settings.
Covered by `tests/e2e/auth.spec.ts` (mobile + desktop Chrome): sign up via magic link →
lands on Settings → address matches `u-xxxxxxxx@in.keeptrack.app` → log out → log in again →
same address.

### Built

| Item                                                                     | Where                                                                         |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Next.js 16.4 (App Router, Turbopack, Cache Components) + TS              | `app/`, `next.config.ts`                                                      |
| Tailwind v4 + shadcn/ui (base-nova)                                      | `app/globals.css`, `components/ui/`                                           |
| ESLint (next + prettier), Prettier (+ tailwind plugin)                   | `eslint.config.mjs`, `.prettierrc.json`                                       |
| Vitest (unit), Playwright (e2e)                                          | `vitest.config.mts`, `playwright.config.ts`, `tests/`                         |
| Drizzle schema for **all** Section 5 tables + Auth.js tables             | `lib/db/schema.ts`, migration `drizzle/0000_init.sql`                         |
| Auth.js v5: magic link (Resend) + Google (`openid email profile`)        | `lib/auth.ts`, `app/api/auth/[...nextauth]/route.ts`                          |
| Forwarding address created on first login (+ idempotent backstop)        | `lib/forwarding.ts`, `lib/users.ts` (`events.createUser`, Dashboard/Settings) |
| Browser timezone detected on first login                                 | `components/timezone-sync.tsx`, `app/actions/user.ts`                         |
| Mobile-first layout: bottom tab bar on phones, top nav from `md`         | `app/(app)/layout.tsx`, `components/app-nav.tsx`                              |
| Pages: landing, login, check-email, auth error, dashboard, add, settings | `app/(marketing)`, `app/login`, `app/(app)`                                   |
| Env validation with zod (lazy, never prints values)                      | `lib/env.ts`, `.env.example`                                                  |
| Optimistic route guard + real DAL check                                  | `proxy.ts`, `lib/session.ts`                                                  |
| Local Postgres                                                           | `docker-compose.yml` (port 5434)                                              |

### Edge cases handled in this phase

- **EC-ACC-01** Expired/used magic link → `/login/error` with "Send new link" (e2e tested).
- **EC-ACC-02** Google + magic link with the same email → linked (`allowDangerousEmailAccountLinking`; Google verifies email).
- **EC-ACC-04 (partial)** Local parts are globally unique forever, so they are never reassigned.
- **EC-ACC-08** Auth logger prints error names/codes only; env errors never echo values.
- **EC-SEC-03** All user data goes through `getCurrentUser()`; `user_id` comes from the session only.
- Open-redirect protection on `callbackUrl` (`lib/safe-redirect.ts`, unit tested).

### Decisions and deviations (please review)

- **Extra columns beyond Section 5**, all referenced elsewhere in the plan:
  `users.timezone_detected` (F1 "detect timezone on first login" needs a flag),
  `users.pending_gmail_code` + `_expires_at` (Section 6.2),
  `purchases.user_edited_fields` (Section 6.4 / EC-DATE-10),
  Auth.js adapter fields on `users` (`email_verified`, `image`).
- **Purchase dedupe index** is `(user_id, coalesce(store_id, lower(store_name)), external_order_id)`
  where `external_order_id is not null and deleted_at is null`, which matches the 6.4 key
  ("store_id or normalized store_name"). Soft-deleted purchases don't block re-import.
- **`audit_log.user_id`** is `ON DELETE SET NULL`, so account deletion leaves no rows tied to the user (Phase 6 acceptance).
- **Enumerations** are `text` + `CHECK` constraints (cheap to extend) rather than Postgres enums.
- **Resend** chosen for outbound email (the plan allows Postmark or Resend).
- **Database sessions** (not JWT), so sessions can be revoked on account deletion.
- **npm** instead of pnpm (pnpm isn't installed here). `pnpm eval:parser` in Section 13 becomes `npm run eval:parser` in Phase 3.
- Kept the scaffold's `cacheComponents`; session reads sit inside `<Suspense>` as Next 16 requires.
- Without `RESEND_API_KEY` in development, magic links are printed to the server console.
  With `E2E_MAGIC_LINK_DIR` set, they're written to files for Playwright. Both are refused when `NODE_ENV=production`.
- The magic-link action uses `signIn(..., { redirect: false })` and then redirects to `/login/check-email`.
  Auth.js's default redirect to `/api/auth/verify-request` isn't followed by the client router after a server action.

### Known issues / notes

- E2E runs against `next dev` (production mode refuses the test-only magic-link sink), so the suite is serial with longer timeouts. The first run is slow while routes compile.
- Google sign-in is wired but untested end-to-end (needs real OAuth credentials). It's hidden unless both `AUTH_GOOGLE_*` vars are set.
- The `onboarding` route is guarded in `proxy.ts` but not built yet (planned for Phase 3 with the Gmail setup guide).

### TODOs carried forward

- `TODO EC-SEC-04` Rate-limit magic-link requests (`app/actions/auth.ts`) → Phase 6.
- **EC-DATE-08:** a timezone change from Settings must recompute unsent reminders → Phase 5 (Settings editing isn't built yet).
- **EC-ACC-06:** regenerate forwarding address with a 7-day grace period → with the Settings edit work.

## Phase 2 — Manual purchases + deadlines ✅

**Acceptance:** all deadline tests pass; a manual purchase shows the correct countdown.

- Unit: `tests/unit/deadlines.test.ts` (40 cases) plus date/countdown, status, and input tests.
  123 tests pass, including under server timezones UTC, New York, Kiritimati (UTC+14) and Pago Pago (UTC−11).
- E2E: `tests/e2e/purchases.spec.ts`. Add a purchase delivered yesterday with a 10-day window →
  "Return: 9 days left" on the detail page and the dashboard → mark Returned → moves to History.

### Built

| Item                                                                                     | Where                                                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Calendar-date helpers (timezone/DST safe)                                                | `lib/dates.ts`                                                                                   |
| `computeDeadlines()` (Section 8): window priority, base date, per-item, warranty, expiry | `lib/deadlines/compute.ts`                                                                       |
| Countdown chips: red ≤3, amber ≤7, `~` for estimates                                     | `lib/deadlines/countdown.ts`, `components/purchases/countdown-chip.tsx`                          |
| Store seed (top 10), idempotent                                                          | `lib/db/seed/stores.ts`, `scripts/seed-stores.ts` (`npm run db:seed`)                            |
| Manual add / edit / soft delete, multi-item, item-level status                           | `components/purchases/purchase-form.tsx`, `lib/purchases/service.ts`, `app/actions/purchases.ts` |
| Input validation (shared by client and server)                                           | `lib/purchases/input.ts`                                                                         |
| Dashboard tabs: Returns closing soon / Under warranty / Needs review / History           | `app/(app)/dashboard/page.tsx`, `lib/purchases/buckets.ts`                                       |
| Purchase detail + edit pages                                                             | `app/(app)/purchases/[id]/`                                                                      |
| Status actions: Returned / Keeping it / Order cancelled / Mark active again              | `components/purchases/status-actions.tsx`, `lib/purchases/status.ts`                             |

### Edge cases handled

- **EC-DATE-01** Unknown or expected delivery → estimated deadline (`~`); recomputed when the delivery date is set.
- **EC-DATE-02** Deadline already passed → "Closed"; status `expired` only if no warranty remains.
- **EC-DATE-04** Unknown window → `needs_review`, Needs review tab, "Set return window" prompt.
- **EC-DATE-05** Final sale / 0-day window → no return deadline, "Final sale" badge.
- **EC-DATE-06/07** Month-end and leap-day arithmetic (unit tested).
- **EC-DATE-10** `user_edited_fields` recorded on manual create/edit, so Phase 3 email merges won't overwrite them.
- **EC-DATE-11** Partial returns: item-level status; the purchase stays active until all items are resolved.
- **EC-DATE-12** Extended warranty: the later end date wins.
- **EC-ING-02 (manual)** The same order number from the same store can't be added twice.
- **EC-ING-04** Per-item return windows by category; the earliest one is shown.
- **EC-ING-22** Dates are calendar dates; deadlines end at 23:59:59.999 in the user's timezone.
- **EC-ING-25** `digital` category is non-returnable by default; warranty is still tracked.
- **EC-DATE-08/09** The deadline instant is computed from the user's timezone and DST (unit tested). Reminder recompute is Phase 5.

### Decisions (please review)

- **Store policies verified 2026-11-25 from each retailer's official page** (quotes and URLs are in
  `lib/db/seed/stores.ts`; `tests/unit/store-seeds.test.ts` enforces "verified with a source, or null"):

  | Store         | Default             | Counts from                              | Category rules                                            |
  | ------------- | ------------------- | ---------------------------------------- | --------------------------------------------------------- |
  | Flipkart      | none (per category) | delivery                                 | fashion 10, home 7, electronics 7, appliance 7, grocery 2 |
  | Nykaa         | 15                  | delivery                                 | appliance: non-returnable                                 |
  | IKEA (India)  | 365                 | order (start not stated; earlier option) | grocery: non-returnable                                   |
  | Apple (US)    | 14                  | delivery                                 | none                                                      |
  | Best Buy (US) | 15                  | delivery                                 | electronics 14, digital: non-returnable                   |

  Where a store's range spans one of our categories, the **shorter** window is stored (remind early).
  Several Flipkart windows are replacement-only; we still track the date.
  **Not verified (left `null`, users are asked):** Amazon.in and Amazon.com (HTTP 503), Myntra (timeout),
  AJIO and Croma (HTTP 403 to automated readers). Re-check them by hand, or retry later.
  Best Buy paid-member windows (60 days) and holiday extensions aren't modelled; users can enter their own window.
  Sender domains are best-known values; confirm them against real emails in Phase 3.

- **The return-window hint is category-aware** (`lib/purchases/policy-hint.ts`): it shows the policy for the
  chosen categories, says when a category is non-returnable or not covered, and fills the placeholder.
- **Unknown store → window counts from the order date, marked estimated.** This follows the plan's
  "pick the earlier date when unsure" rule. If the delivery date is the same as the order date (bought in person),
  the deadline is exact.
- **Warranty starts at actual delivery**, or the order date if delivery is only expected.
- **A future delivery date counts as "expected"** (`delivery_date_estimated = true`).
- **New column** `purchases.return_window_source` (`user | email | category | store`), so a user-set window
  (priority 1) is distinguishable from a policy-derived one. Migration `drizzle/0001_*`.
  `purchase_items.category` now has a CHECK constraint.
- **Server actions instead of REST routes** for purchase mutations (the plan allows this). The `GET /api/purchases`
  JSON endpoint will be added in Phase 5 for the offline dashboard cache.
- **"Mark as active again"** resets every item to active (partial-return detail is lost on reopen).
- **E2E has its own build folder** (`NEXT_DIST_DIR=.next-e2e`), so tests can run while `npm run dev` is up.

### TODOs carried forward

- `TODO EC-PUSH-06` Cancel unsent return reminders on status change (`lib/purchases/service.ts`) → Phase 5.
- Daily cleanup cron to flip `active → expired` (Section 8). The dashboard already buckets by today's date,
  so it's correct without the cron → Phase 3 (`/api/cron/cleanup`).
- **EC-ING-24** pre-orders: create reminders only once delivery is known or estimated → Phase 5.
- **Re-compute existing purchases when store policies change.** Saved deadlines currently update only on
  edit or status change → run it from the Phase 3 daily cleanup job (needed before launch, when policies are re-verified).

## Phase 3 — Inbound email pipeline ✅ (verified; store templates wait for real sample emails)

**Mode:** LLM fallback fully built but **off until `ANTHROPIC_API_KEY` is set** (plan B). Emails that no
store template can read become a pre-filled "Needs review" draft via the generic extractor. Adding the
key and restarting the server switches the LLM on with no code change.

**Verified 2026-11-25:** 200 unit tests, lint, typecheck, production build, and the full Playwright suite
(auth, purchases, Postmark inbound, Resend inbound via a local Receiving-API mock, dev paste tool).

### Built

| Item                                                                                                                                                                                                    | Where                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Webhook `POST /api/inbound/email`: Resend (Svix signature, 5 min replay window) or Postmark (Basic auth), 15 MB cap, idempotency, recipient resolution with 7-day grace, 50/h rate limit, never bounces | `app/api/inbound/email/route.ts`, `lib/ingest/receive.ts`, `lib/ingest/resend.ts`, `lib/ingest/postmark.ts` |
| Resend content fetch during processing (Receiving API + PDF attachments), retryable vs. permanent failures                                                                                              | `lib/ingest/resend.ts`, `lib/ingest/process.ts`                                                             |
| Dev-only "Paste an email" tool (`/dev/inbound`, linked from Settings) feeding the same pipeline                                                                                                         | `app/(app)/dev/inbound`, `app/actions/dev-inbound.ts`                                                       |
| AES-256-GCM raw storage, nulled after processing, hard 24 h purge                                                                                                                                       | `lib/crypto.ts`, `lib/ingest/process.ts`, `lib/cleanup.ts`                                                  |
| Forward unwrapping (Gmail, Apple Mail, Outlook, auto-forward), HTML → text, 30k cap, store matching                                                                                                     | `lib/ingest/unwrap.ts`, `html-to-text.ts`, `store-match.ts`                                                 |
| PDF invoice text (EC-ING-08), image-only detection (EC-ING-09)                                                                                                                                          | `lib/ingest/pdf.ts`, `html-to-text.ts`                                                                      |
| Gmail verification code → shown live on `/onboarding` (3 s polling); auto-forward marks Gmail verified                                                                                                  | `lib/ingest/gmail-verification.ts`, `app/(app)/onboarding`, `app/api/me/gmail-code`                         |
| Template registry (empty until real emails), rule classifier, generic extractor                                                                                                                         | `lib/ingest/templates/index.ts`, `classify.ts`, `generic-extract.ts`                                        |
| LLM fallback: redaction, `<email>` wrapping, structured output + zod re-validation, 20 s timeout, 1 retry, daily caps                                                                                   | `lib/ingest/redact.ts`, `llm.ts`, `process.ts`                                                              |
| Merge rules (6.4) incl. partial cancel/return, dedupe without order id, user edits protected                                                                                                            | `lib/ingest/merge.ts`, `upsert.ts`                                                                          |
| Review screen: reasons + "Looks right" + Edit; "What we stored from your emails"; "Emails we couldn't read"                                                                                             | `components/purchases/review-callout.tsx`, `email-provenance.tsx`, dashboard                                |
| Cron: `/api/cron/retry` (5 min, backoff 5/30/120, stuck > 10 min reset), `/api/cron/cleanup` (daily purge + recompute all open purchases)                                                               | `app/api/cron/*`, `vercel.json`                                                                             |

### Decisions / deviations

- **Inbound provider: Resend instead of Postmark** (approved 2026-11-25). Resend gives every account a
  catch-all `<id>.resend.app` receiving domain, so no domain purchase is needed and forwarding addresses
  keep their `u-xxxxxxxx@` form. Resend webhooks carry metadata only; the encrypted row stores a pointer
  (`{provider:"resend", emailId}`) and the content is fetched from the Receiving API at processing time,
  in memory only. Signature verification is implemented directly (Svix scheme), no new dependency.
  Postmark support stays: the same URL accepts either, chosen by the request (`svix-id` header vs Basic auth).
- **Privacy note:** Resend itself keeps received emails for its retention period (30 days on Free).
  Our copy still follows the 24 h rule. `TODO EC-ACC-07`: delete the provider copy after processing if
  Resend adds a delete endpoint for received emails.
- `RESEND_API_KEY` must be a **full access** key to read received emails (a sending-only key gets 401;
  those emails stay retryable until the key is fixed).

- **No store templates yet.** Section 7 requires 3+ real anonymized emails per store; none were provided.
  The registry is ready; the e2e tests use clearly-labelled synthetic payloads only.
- **Haiku 5.5 rejects `temperature`**, so determinism comes from structured outputs + `effort: "low"`
  instead of the plan's "temperature 0".
- New columns: `inbound_emails.llm_parsed_at` (cost caps), `inbound_emails.review_reason`,
  `purchases.review_reasons` (migration `0002`).
- The daily cleanup job now recomputes every open purchase, which also resolves the Phase 2 TODO about
  store-policy changes.

### Still to do before Phase 3 is accepted

- ~~Live mail~~ — working since 2026-11-25 via Resend receiving + a cloudflared tunnel (the tunnel URL
  changes on restart; update the Resend webhook when it does).
- Real store templates once sample emails arrive.
- ~~Notifications (EC-ING-10/14, LLM cap)~~ — done in Phase 5.

## Phase 4 — Receipts & documents ⏸ (on hold at the user's request, 2026-11-25)

Not started. Build only when the user asks.

## Phase 5 — Reminders & PWA ✅

**Acceptance:** installable PWA; reminders by push with email fallback. Verified with unit tests (reminder
rules across timezones/DST/quiet hours) and Playwright (`tests/e2e/reminders.spec.ts`): manifest + icons +
service worker, reminders scheduled on save, email fallback, encrypted VAPID-signed push to every device
(through a local fake push service), digest, expired-device cleanup, notification "Keeping it" button,
reminder-hour change reschedules, offline banner + saved dashboard, logout clears the saved copy.
**Still to check by hand on real devices:** Lighthouse installability on the deployed HTTPS URL, push on
Android Chrome and on an installed iOS PWA (16.4+). These need HTTPS (deploy or tunnel).

### Built

| Item                                                                                                                                                                                | Where                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Reminder rules (Section 9): T-7/3/1/0, W-30/7 per item, review +1h/+2d, quiet hours 22–08, DST-safe                                                                                 | `lib/reminders/schedule.ts`                                                         |
| Regeneration on every change (create, edit, status, delete, email merge, daily recompute, timezone/hour change)                                                                     | `lib/reminders/service.ts`, `lib/purchases/service.ts`                              |
| Sender `/api/cron/reminders` (15 min): `FOR UPDATE SKIP LOCKED`, re-check status (EC-PUSH-06), quiet hours, digest (EC-PUSH-05), push → email fallback                              | `lib/reminders/send.ts`, `app/api/cron/reminders`                                   |
| Web Push: VAPID, all devices (EC-PUSH-04), 404/410 → delete (EC-PUSH-03), 5 failures → delete                                                                                       | `lib/push/send.ts`                                                                  |
| Email fallback + one-off notices (EC-ING-09/10/14, LLM cap)                                                                                                                         | `lib/email/send.ts`, `lib/notify.ts`                                                |
| Service worker: push, "Returned"/"Keeping it" buttons, offline page rendered from saved JSON, update prompt (EC-PWA-02)                                                             | `public/sw.js`, `components/pwa/service-worker.tsx`, `app/api/notifications/action` |
| Manifest, icons (192/512/maskable/apple/badge), iOS meta                                                                                                                            | `app/manifest.ts`, `scripts/generate-icons.mjs` (`npm run icons`)                   |
| Settings: notifications (permission only on tap, iOS install guide EC-PUSH-01, blocked hint EC-PUSH-02, test button), reminder hour/timezone/email toggle, install card (EC-PWA-03) | `components/pwa/*`, `components/settings/*`                                         |
| Offline: banner + data-changing buttons disabled (`useOffline`), `GET /api/purchases` cached by the worker                                                                          | `components/pwa/offline-*.tsx`, `app/api/purchases`                                 |
| Local scheduler for development                                                                                                                                                     | `scripts/dev-cron.mjs` (`npm run cron:dev`)                                         |

### Decisions (please review)

- **Push requests go through `fetch`**; `web-push` only encrypts and signs (`generateRequestDetails`). Its
  built-in sender is HTTPS-only and has no per-request timeout.
- **The offline page is built by the service worker** from the saved `/api/purchases` JSON, with no app
  JavaScript, so it works even for pages never opened before. App HTML is never cached (personal data).
  The saved copy is deleted on logout and when the API answers 401.
- **Reminder hours are limited to 08:00–21:00** in Settings, so a scheduled reminder never lands in quiet hours.
  A reminder due during quiet hours waits until 08:00, unless the deadline passes first (then it's dropped).
- A deadline ≤ 1 day away gets one reminder right away; the last-day (T-0) reminder still follows if it's tomorrow.
- **`VAPID_SUBJECT` is a generic `mailto:`** (push services see it). Use your real support address when you have a domain.
- `useOffline` (experimental in Next 16.4) is enabled for offline detection and automatic retry.

### TODOs carried forward

- **EC-ACC-06** "Regenerate forwarding address" (the rate-limit notice points to Settings) → with account editing.
- Claim follow-up reminders → Phase 6 claims.
- `TODO EC-SEC-04` rate limits → Phase 6.

## Deployment (2026-11-25)

- **Production:** https://order-info-tracker.vercel.app (Vercel Hobby, functions in `sin1`).
- **Database:** Neon (free, Singapore) via the Vercel Marketplace; migrations run with `DATABASE_URL_UNPOOLED`.
- **Inbound:** Resend receiving webhook → `/api/inbound/email`.
- **Scheduler:** Vercel runs only the daily cleanup (Hobby allows once a day). cron-job.org calls
  `/api/cron/reminders` (15 min) and `/api/cron/retry` (5 min) with `x-cron-secret`.
- **Sign-in by code:** email links open in the browser, not the installed app (iOS keeps separate
  cookies), so the email also carries an 8-character code (single use, 15 minutes).

## Phase 6 — Export, delete, polish ✅ (warranty claims removed from scope)

**Acceptance:** the full journey test passes (sign up → email → purchase → returned → reminders
cancelled → export → delete) and deletion leaves no rows for the user (`tests/e2e/account.spec.ts`).
Accessibility: axe WCAG 2.1 A/AA checks pass on all public and app pages (`tests/e2e/a11y.spec.ts`).

### Built

| Item                                                                                                              | Where                                                                 |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Export zip (JSON + CSV, CSV-injection safe), 10/day                                                               | `lib/account.ts`, `lib/csv.ts`, `app/api/me/export`                   |
| Delete account: hard delete + cascade, address kept as an unlinked tombstone (never reused)                       | `lib/account.ts`, migration `0003`                                    |
| New forwarding address (old one works 7 more days), 3/day                                                         | `lib/account.ts`, `components/settings/regenerate-address-button.tsx` |
| Rate limits in Postgres (hashed keys): sign-in emails 5/h per address + 20/h per network, code attempts 10/15 min | `lib/rate-limit.ts`                                                   |
| Audit log: sign-in/out, export, delete, address change, settings, push on/off                                     | `lib/audit.ts`                                                        |
| Currency in Settings; error/404/global-error pages; skip link                                                     | `app/(app)/error.tsx`, `app/not-found.tsx`, `app/global-error.tsx`    |
| Privacy and Terms pages (plain language)                                                                          | `app/(marketing)/privacy`, `app/(marketing)/terms`                    |

### Decisions (please review)

- **Warranty claims (F8) are out of scope** at your request: no claim screens, drafts or follow-ups.
- **Privacy/Terms are a plain-language draft, not legal advice.** Set `CONTACT_EMAIL` and have them
  reviewed before inviting other people.
- **Sentry not added:** it needs an account and DSN. Errors go to Vercel logs (codes only).
- **`fflate`** added for the export zip (tiny, no dependencies). **`@axe-core/playwright`** for tests only.
- Rate limiting is per Postgres row (fixed window) — fine at this scale, no extra service.

## Order tracking ✅ (added on request, 2026-11-26)

Track everything you ordered, from any store or app, until it's delivered.

- **Orders tab** (first on the dashboard): open purchases without a confirmed delivery, soonest expected
  arrival first. Cards show the stage and ETA ("Shipped · arriving ~28 Nov", "late?" once overdue).
- **Stages:** Ordered → Shipped → Out for delivery → Delivered. "Delivered" is the actual delivery date
  (not a separate flag), so the return window and the stage can't disagree. Migration `0004` adds
  `purchases.shipping_status`.
- **From emails:** shipped / "out for delivery" emails move the stage forward only (never back); a
  delivered email sets the delivery date. The classifier no longer treats "will be delivered today" or
  "arriving" as delivered (that would have started return windows early).
- **By hand:** "Mark as shipped", "Out for delivery", "Mark as delivered" (asks for the date; the return
  window counts from it), and "Not delivered yet?" to undo.
- **"Did your order arrive?" reminder** the day after the expected delivery, or 7 days after ordering if
  no date is known (`delivery_check`).
- Tests: `tests/unit/order-stage.test.ts`, merge/classifier/reminder unit tests, `tests/e2e/orders.spec.ts`.

## Warranty hidden ✅ (2026-11-26, to keep the app simple)

- `FEATURES.warranty = false` (`lib/features.ts`) hides the Under warranty tab, warranty chips and
  purchase-page lines, the warranty/serial/extended-warranty form fields, warranty reminders (existing
  ones are cancelled at send time) and the offline page's warranty list. Copy now talks about orders and
  returns.
- Nothing was deleted: warranty dates are still computed and stored, and the unit tests still cover the
  warranty rules with the switch forced on. Planned as **Phase 8 — Warranty tracking** in
  `IMPLEMENTATION_PLAN.md`, to build only when requested.

## Share screenshots to the app ✅ (added on request, 2026-11-26; awaiting device testing)

Take a screenshot of an order in any shopping app → Share → KeepTrack → review → save. Also takes
shared PDF invoices and text, and the same flow runs from **Add → Upload screenshot or PDF** (iPhone,
desktop).

- **Share target** (`app/manifest.ts`): Android only, installed app only. `public/sw.js` receives the
  POST, keeps the files on the device (IndexedDB `keeptrack-shares`; client helper `lib/shares/idb.ts`)
  and opens `/add/review?share=<id>`. `POST /share-target` on the server covers a service worker that
  isn't active yet (EC-SHR-16). iPhone Safari has no share target, so iPhone uses the Upload button.
- **Reading screenshots — Tesseract hybrid** (decided with the user):
  - no `ANTHROPIC_API_KEY` (today): OCR **on the device** with Tesseract.js, then the text goes to the
    existing rule-based parser plus screenshot rules (`lib/uploads/screen-text.ts`: dates without a
    year, "Order ID - OD…", item title above "Sold by"/"Qty"). Results are always highlighted for
    checking. The OCR files (~7 MB, cached after first use) are served from our own site
    (`public/ocr`, copied by `scripts/copy-ocr-assets.mjs` on `npm install`), never a CDN.
  - with the key: all images of a share go to Claude's vision in one call (`lib/uploads/vision.ts`,
    prompt ignores status bar, ads, addresses, phone numbers); OCR stays the fallback when the API is
    down or the daily limit is reached.
- **Server** `POST /api/uploads/receipt` (`lib/uploads/extract.ts`): up to 5 files + text + OCR text;
  file types sniffed from the bytes; PDFs → text parser; text that's only a product link →
  "screenshot the order page instead" (the link is never fetched); several orders → choose which to
  add; duplicate check (same order number, or same store + date ±1 day + total) → **Update existing /
  Add anyway**. Rate limit 20 a day per user. Nothing is stored; logs carry counts only.
  `POST /api/uploads/heic` converts HEIC photos the phone's browser can't open (`heic-convert`).
- **Review** `/add/review` reuses the purchase form (new optional props: custom save, highlighted
  fields, extra buttons). Offline → kept and read when back online; left unsaved → dashboard banner,
  expires after 7 days; signed out → back to the review after sign-in; logout clears shares.
- **Tips:** Add page line and a one-time dashboard card on phones (Android installed / not installed /
  iPhone wording), including "Don't see KeepTrack in Share? Reopen the app or reinstall it."
- **New packages (approved):** `tesseract.js`, `@tesseract.js-data/eng`, `heic-convert`; dev:
  `fake-indexeddb`, `@types/heic-convert`.
- Tests: `tests/unit/shares.test.ts`, `uploads.test.ts`, `uploads-vision.test.ts`; `tests/e2e/share.spec.ts`
  (real OCR in the browser, PDF via the service worker, link-only, offline, signed-out, duplicates,
  unsupported files, server fallback, API checks).

### Decisions / deviations (please review)

- **4 MB per share instead of 10 MB:** Vercel functions accept at most 4.5 MB per request. Images are
  compressed first (1600 px JPEG), so this only limits large PDFs ("try a screenshot of it instead").
- **No "Keep as proof":** there's no file storage yet (rest of Phase 4 stays on hold), so shared
  images are never stored.
- **Saved purchases** record `source` = `receipt_image` / `receipt_pdf`.

### Not verified yet

- On a real Android phone (share sheet, HEIC photos) — needs a deploy; see the manual steps in the
  share spec. Changing the manifest means installed apps show "Share to KeepTrack" only after the PWA
  updates or is reinstalled.
- Real Claude vision calls (no API key yet); covered by mocked unit tests.

## Fewer reviews, Gmail setup fixes, new landing page (2026-11-27)

- **Reading emails without an API key** (`lib/ingest/generic-extract.ts`): item names from product
  photo captions (Amazon, Flipkart), "Name × 1" lines (Shopify stores) or the subject; first
  non-zero total; "Delivery by" / "Arriving tomorrow"; a cautious category guess from clear words.
  A complete read (order number + date + items) scores 0.8, so it no longer lands in "Needs review"
  just because the LLM is off.
- **Invisible characters stripped** (`stripInvisible`): Amazon wraps order numbers in U+202B, which
  hid them, so shipped/delivered emails created a second purchase.
- **Status emails match by item** (`lib/ingest/upsert.ts`): a shipped/delivered/cancel/return
  email without a known order number updates the same store's recent order with the same item.
- **Gmail forwarding confirmation** now arrives as a link, not a code: the setup page shows a
  "Confirm forwarding in Gmail" button (only `mail.google.com/mail/vf-…` links are accepted).
- **Gmail filter** shared in `lib/gmail-filter.ts`; adds Meesho, Shopify stores (`shopifyemail.com`),
  "dispatched", "delivery", "return". Setup says to keep Gmail's Forwarding on "Disable forwarding".
- **Landing page** rebuilt: animated order → reminder hero, store strip, auto-forward setup,
  install steps per phone, FAQ. CSS modules don't work here (the Tailwind Turbopack rule turns
  `.module.css` into plain CSS), so it uses `app/(marketing)/landing.css` with `lp-` classes.
- **Still asks for the return window** for Amazon.in/.com, Myntra, AJIO and Croma: their policies
  aren't verified yet (pages were unreadable on 2026-11-25).

## Order journey, step 1 ✅ (2026-11-30)

Track each item from delivery to the money back. Migration `drizzle/0005_order_journey.sql` (nullable columns only).

| Item                                                                             | Where                                                                      |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Journey state machine (refund, replacement, cancel, keep, undo)                  | `lib/purchases/journey.ts`, `tests/unit/journey.test.ts`                   |
| Item timeline + buttons on the purchase page                                     | `components/purchases/item-journey.tsx`, `app/actions/returns.ts`          |
| Whole-order buttons only for 0 or 2+ items                                       | `components/purchases/status-actions.tsx`                                  |
| Tabs: On the way / Delivered / Returns & refunds / History, pending refund total | `lib/purchases/buckets.ts`, `app/(app)/dashboard/page.tsx`                 |
| 7-day estimated window when unknown; no "needs review" from deadlines            | `lib/deadlines/compute.ts`                                                 |
| Reminders T-3/T-1/T-0, delivery, pickup and refund checks; notification actions  | `lib/reminders/*`, `app/api/notifications/action/route.ts`, `public/sw.js` |
| Email ingest applies stage dates and item steps (refund completed, cancelled)    | `lib/ingest/merge.ts`, `lib/ingest/upsert.ts`, `lib/ingest/process.ts`     |
| CSV export includes journey columns                                              | `lib/account.ts`                                                           |

### Decisions (please review)

- A return counts the refund as expected 7 days after the refund starts (or after cancellation).
- A replacement is a return without a refund; once delivered, the item is active again and its return window restarts from the new delivery date.
- Steps only move forward so a late email can't undo progress; Undo resets the item.

Next: step 2 (read return/pickup/refund emails — needs real samples), step 3 (late-refund follow-ups, monthly summary).

## Lifecycle refactor, Phase A: decision vs return status ✅ (2026-11-30)

Migration `drizzle/0006_return_decisions.sql`: adds `purchase_items.return_closed_on`, `purchases.order_date_estimated`, allows return stages `rejected` and `cancelled`. Data changes touch only rows created by the step-1 journey (items still with the user go back to undecided); older returned/kept/expired rows are left as they were. Orders previously flagged `missing_order_date` are marked as estimated.

| Item                                                                                        | Where                                                                         |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Decision follows the return: "returned" only once picked up / refunding (refund path)       | `lib/purchases/journey.ts` (`decisionFor`, `canStartReturn`)                  |
| "Cancel return" (before pickup) and "Store rejected it"; timeline shows how it ended        | `lib/purchases/journey.ts`, `components/purchases/item-journey.tsx`           |
| Returns under way leave the countdown/reminders and don't expire the purchase               | `lib/deadlines/compute.ts`, `lib/purchases/service.ts`                        |
| Estimated order date from the email date; a later stated date replaces it; the user's never | `lib/ingest/merge.ts`, `lib/ingest/upsert.ts`, `lib/purchases/service.ts`     |
| "~" on estimated order dates (card and purchase page)                                       | `components/purchases/purchase-card.tsx`, `app/(app)/purchases/[id]/page.tsx` |

Spec name mapping: `returned_to_seller` = `picked_up`, `refund_initiated` = `refund_started`, `not_requested` = no return stage, decision `undecided` = `active`.

Tests: `tests/unit/journey.test.ts` (request ≠ returned, refund started ≠ refunded, cancel/reject), `tests/unit/deadlines.test.ts` (returns under way, partial return), `tests/unit/ingest-merge-llm.test.ts` (estimated order date, return after rejection), `tests/e2e/journey.spec.ts` (call off / rejected).

Deployed 2026-11-30 (`8916b41`, migration 0006 applied to production).

## Lifecycle refactor, Phase B: Review only for emails we can't place ✅ (2026-11-30)

Migration `drizzle/0007_email_review.sql`: `inbound_emails.review_data` (encrypted), a check on the four review reasons. Data: emails that already made a purchase leave Review; older reasons (`processing_failed`, …) become `critical_extraction_failure`; purchases drop the non-critical flags (`llm_unavailable`, `llm_cap_reached`, `unknown_return_window`, `missing_order_date`).

| Rule                                                                                                          | Where                                                                      |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Unmatched cancel/return/refund email → Review `unmatched_order` (was silently ignored)                        | `lib/ingest/merge.ts` (`planMerge`)                                        |
| No order number, items, or amount + date → Review `insufficient_order_identity` (was an empty "Order from X") | `lib/ingest/merge.ts` (`hasOrderIdentity`)                                 |
| Several orders fit → Review `ambiguous_order_match` with the candidates (was a new order or dropped)          | `lib/ingest/merge.ts` (`pickMatch`), `lib/ingest/upsert.ts`                |
| Unreadable (images only, fetch/parse failure) → `critical_extraction_failure`                                 | `lib/ingest/process.ts`, `lib/cleanup.ts`                                  |
| What we read is saved encrypted before the raw email is deleted; dropped after 30 days                        | `lib/ingest/process.ts` (`ReviewData`, `readReviewData`), `lib/cleanup.ts` |
| Automatic reading off/capped no longer flags the purchase                                                     | `lib/ingest/process.ts`                                                    |

Tests: `tests/unit/ingest-merge-llm.test.ts` (unmatched, insufficient identity, normal sequence never reviewed, `pickMatch` duplicate/ambiguous/in-transit/different number), `tests/e2e/inbound.spec.ts` (unmatched cancellation → Review with data kept and raw gone; a known order's emails all `parsed`).

Deployed 2026-11-30 (`44d31ba`, migration 0007 applied to production).

## Lifecycle refactor, Phase C: the Review tab ✅ (2026-11-30)

No migration. Review is the fifth dashboard tab and lists emails, not purchases.

| Item                                                                                                                            | Where                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Review list: reason, store, subject, order number, date, amount, items (decrypted for the owner only)                           | `lib/ingest/review.ts` (`listReviewEmails`), `components/review/review-list.tsx`          |
| "Add to this order": the ambiguous shortlist, or the same store's recent orders; applies the email through the same merge rules | `lib/ingest/review.ts` (`attachReviewEmail`), `lib/ingest/upsert.ts` (`targetPurchaseId`) |
| "Add as new order": prefilled, editable form; saving links the email to the new purchase                                        | `app/(app)/review/[id]/page.tsx`, `components/review/email-draft-form.tsx`                |
| "Ignore": leaves Review and deletes what we read                                                                                | `lib/ingest/review.ts` (`ignoreReviewEmail`), `app/actions/review.ts`                     |
| A resolved email keeps no review data; one link to Review on the other tabs                                                     | `app/(app)/dashboard/page.tsx`                                                            |

Tests: `tests/e2e/inbound.spec.ts` → "Review" (an email that fits two orders waits for you to pick one and changes only that order; attach to the order you pick; add as new order with prefilled details; ignore); `tests/e2e/a11y.spec.ts` covers the Review tab.

Deployed 2026-11-30 (`6446e71`, no migration).

## Lifecycle refactor, Phase D: order history ✅ (2026-11-30)

Migration `drizzle/0008_purchase_events.sql`: new table `purchase_events` (cascades with the user and the purchase; item and email links set null if those go). Additive only. Existing orders start their history from now (nothing to backfill reliably).

| Item                                                                                         | Where                                           |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Event model, plain-language lines ("Kettle: Return requested · 3 Mar 2026 · from an email")  | `lib/purchases/events.ts`                       |
| Writer, in the same transaction as each change                                               | `lib/purchases/record-events.ts`                |
| User changes: added, edited (which fields), order stages, delivered, journey steps           | `lib/purchases/service.ts`                      |
| Email changes: added, shipped/out for delivery, delivered, item steps, with the email linked | `lib/ingest/upsert.ts`, `lib/ingest/process.ts` |
| Email attached from Review                                                                   | `lib/ingest/review.ts`                          |
| "History" section on the purchase page                                                       | `components/purchases/purchase-history.tsx`     |
| `order_history.csv` in the data export                                                       | `lib/account.ts`                                |

Tests: `tests/unit/events.test.ts`; `tests/e2e/journey.spec.ts` (every step in the history, newest first, "by you"); `tests/e2e/inbound.spec.ts` (email changes "from an email"); `tests/e2e/account.spec.ts` (export file list, history deleted with the account).

Deployed 2026-11-30 (`c8bfcab`, migration 0008 applied to production).

## Fixes from the first real Shopify order (2026-12-01)

Checked on a live Urbano Fashion (Shopify) order confirmation: read completely without an API key (order number, item, price, total, date), created automatically, nothing to review.

| Fix                                                                                                                                                                                                                       | Where                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Suggested refund = what was paid: the order total shared across items by list price (discounts, shipping, taxes included), to the paisa; list price only when the total or a price is unknown; a typed amount always wins | `lib/purchases/journey.ts` (`paidValues`, `defaultRefund`), used by `lib/purchases/service.ts`, `lib/ingest/upsert.ts`, the purchase page |
| Shopify's short order numbers ("Order #1042") read when they follow a "#"; a bare 4-digit number after "order" (a year) is not                                                                                            | `lib/ingest/generic-extract.ts` (`SHORT_ORDER_ID`)                                                                                        |

Tests: `tests/unit/journey.test.ts` (paid shares, refund defaults), `tests/unit/generic-extract-stores.test.ts` (short order numbers).

Deployed 2026-12-01 (`f608938`).

## Light and dark themes ✅ (2026-12-01)

| Item                                                                                                                                                        | Where                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Theme provider (`next-themes`, already a dependency): class on `<html>`, set before first paint; Light / Dark / System, default System; saved on the device | `components/theme-provider.tsx`, `app/layout.tsx`                                    |
| Switch: icon pill at the top right on desktop; labelled "Appearance" card in Settings (phones)                                                              | `components/theme-switch.tsx`, `app/(app)/layout.tsx`, `app/(app)/settings/page.tsx` |
| Dark palette: blue-teal ink, lifted cards, mint primary; native controls dark (`color-scheme`); browser bar colour per device setting                       | `app/globals.css`, `app/layout.tsx`                                                  |
| Status chips and banners: translucent tints in dark; dashboard card chips and the Review banner hover got dark variants                                     | `components/purchases/*`, `components/shares/*`, dashboard                           |
| Panels use `bg-card` (same as the page in light, lifted in dark)                                                                                            | purchase card, item rows, order progress, deadlines, Review list                     |
| Landing hero rings and reminder chip follow the theme (light unchanged)                                                                                     | `app/(marketing)/landing.css`, `app/(marketing)/page.tsx`                            |

Not themed: the offline page drawn by the service worker and the global error page (plain fallbacks).

Tests: `tests/e2e/theme.spec.ts` (System follows the device, a saved choice wins and survives reloads, top bar on desktop, Settings on phones); `tests/e2e/a11y.spec.ts` now runs every page in light and dark.

Refactor complete (Phases A–D). Still open from before: reading real return/pickup/refund emails needs sample emails (store templates), late-refund follow-ups, monthly summary.

## Connected Email Import (Gmail): Phase 1, connection foundation ✅ (2026-12-01, local; not committed)

Plan and full checklist: `CONNECTED_EMAIL_PLAN.md`. Approved by the owner: Google OAuth + Gmail API as a new external service (via `fetch`, no new packages); `inbound_emails` reused instead of a `processed_emails` table; four small changes to existing code (§4 of the plan).

| Item                                                                                                                                                                                                                             | Where                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Migration 0009: `email_connections` (one active per user, partial unique index), `email_sync_jobs` (one queued/running per connection), `inbound_emails.source` + `sync_job_id`                                                  | `lib/db/schema.ts`, `drizzle/0009_email_connections.sql`                                                              |
| OAuth: PKCE (S256), state in an encrypted httpOnly cookie (10 min, user-bound), code exchange, refresh, revoke, id_token → Google account id + email, Gmail scope must be granted                                                | `lib/email-connections/gmail/oauth.ts`                                                                                |
| Connections: one Gmail per user (a different account is refused and its grant revoked; the same account reconnects), tokens AES-256-GCM, refresh failure → `expired`, disconnect (cancel jobs, drop tokens, revoke, keep orders) | `lib/email-connections/connections.ts`                                                                                |
| Routes: connect (→ Google) and callback (→ Settings with a plain-words result)                                                                                                                                                   | `app/api/email-connections/gmail/{connect,callback}/route.ts`                                                         |
| Settings → Connected email card; `/settings/email` page (explainer, status, reconnect, disconnect with confirmation)                                                                                                             | `app/(app)/settings/page.tsx`, `app/(app)/settings/email/page.tsx`, `components/settings/disconnect-gmail-button.tsx` |
| Account deletion revokes Gmail first; export adds `connected_email.json` (no tokens) and a `source` column in the email history                                                                                                  | `lib/account.ts`                                                                                                      |
| Forwarding's 50-emails-an-hour limit counts forwarded emails only                                                                                                                                                                | `lib/ingest/receive.ts`                                                                                               |
| Env: `GMAIL_OAUTH_CLIENT_ID/SECRET` (feature hidden when unset), endpoint overrides for tests                                                                                                                                    | `lib/env.ts`, `.env.example`                                                                                          |

Tests: `tests/unit/gmail-oauth.test.ts` (19: PKCE, state cookie, authorize URL, exchange/refresh/revoke errors, id_token checks, env); `tests/e2e/connected-email.spec.ts` (4, against a local Google mock `tests/e2e/mocks/google-api.mjs` that checks PKCE: connect → status → disconnect + revoke; one account only; denied / unticked scope / forged state; account deletion revokes); `/settings/email` added to the a11y pages.

Not done yet: the Google Cloud OAuth client (owner); nothing reads mail yet (Phase 2 = historical import).

## Fix: Settings hydration error (2026-12-01)

Settings → Reminders showed "Hydration failed" for users saved as `Asia/Kolkata`. Node's timezone list has only the older name `Asia/Calcutta`, while newer browsers list `Asia/Kolkata`, so the server added it to the top of the list and the browser didn't. The list is now built once on the server and passed to the form. Reminder hours use a fixed "6:00 PM" format instead of the device locale. Test: `tests/e2e/account.spec.ts` ("Settings renders the same on server and browser"), which makes the test browser list `Asia/Kolkata` like a real one; it fails without the fix.

## Connected Email Import (Gmail): Phase 2, historical import ✅ (2026-12-01, local; not committed)

Phase 1 committed as `62fc5ea` (not pushed). Owner decisions: old imported orders with no delivery email count as delivered; migration 0010 (`email_sync_jobs.lease_until`).

| Item                                                                                                                                                                               | Where                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Gmail API client (fetch): list, minimal, full message → RawEmail, PDF attachments, history; backoff on 429/5xx/403-rate-limit; safe error codes                                    | `lib/email-connections/gmail/client.ts`, `gmail/messages.ts`                |
| Import job: period + confirm, scan (page token saved with the page, job row locked), read oldest first, derived counts, assumed delivery for old orders, cancel/disconnect release | `lib/email-connections/import.ts`                                           |
| Pipeline: `GmailRef` pointer branch (fetch via the owner's own connection); Gmail-forwarding checks and per-email image notices skipped for imports                                | `lib/email-connections/gmail-ref.ts`, `lib/ingest/process.ts`               |
| Batches: after confirm (`after()`), progress polling, `/api/cron/gmail` (+ `npm run cron:dev`)                                                                                     | `app/actions/email-connections.ts`, `app/api/cron/gmail/route.ts`           |
| UI: choose period → confirm → progress (cancel) → summary with Review link; "Import again"                                                                                         | `components/settings/gmail-import.tsx`, `app/(app)/settings/email/page.tsx` |
| History wording: "Counted as delivered (imported order with no delivery email)"                                                                                                    | `lib/purchases/events.ts`                                                   |
| Daily cleanup's 24 h raw purge applies to forwarded emails only (Gmail rows hold a pointer and carry the email's own date)                                                         | `lib/cleanup.ts`                                                            |

Deviations from the spec (please review): progress comes from a server action the page polls (it also keeps the import moving), not a separate GET route; imported rows use Gmail's arrival time as `received_at`; assumed deliveries are stored as delivered (the history line explains it) rather than shown with "~".

Tests: `tests/unit/gmail-messages.test.ts` (12); `tests/e2e/connected-email.spec.ts` now 7 (import, cancel, cron auth, axe on import screens). The mock Google serves a Gmail mailbox (`tests/e2e/mocks/google-api.mjs`).

## Connected Email Import (Gmail): Phase 3, import hardening ✅ (2026-12-02, local; not committed)

Phases 1–2 are live (`62fc5ea`, `4f3c8d7`, deployed 2026-12-02; Gmail keys set in Vercel by the owner; the owner tried an import on production). Cron jobs on cron-job.org are not set up yet (owner's choice; reminder set).

| Item                                                                                                                                                              | Where                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Catch-up after reading: Gmail change history since the start checkpoint (fallback: search since the import started), same subject filter, newest checkpoint saved | `lib/email-connections/import.ts` (`catchUp`), `gmail/messages.ts` (`matchesImport`), `gmail/client.ts` (`metadata`) |
| Resume: stuck "processing" emails retaken after 10 min; temporary failures retried with backoff; job ends only when no work is left                               | `lib/email-connections/import.ts` (`readQueued`, `hasWork`)                                                          |
| 401 → one forced token refresh; a refused refresh is no longer retried as a network error                                                                         | `gmail/client.ts`, `connections.ts` (`accessTokenFor` `force`)                                                       |
| Access ended mid-job: job failed as "access ended", unread emails released                                                                                        | `connections.ts` (`markConnection`)                                                                                  |
| Counts: unreadable emails counted once ("Couldn't be read (in Review)"); `partially_completed` when there are any                                                 | `import.ts` (`refreshCounts`), `components/settings/gmail-import.tsx`                                                |
| Cron batches ≤ 25 s for cron-job.org's 30 s timeout                                                                                                               | `import.ts` (`CRON_BATCH_BUDGET_MS`)                                                                                 |

Tests: `tests/unit/gmail-messages.test.ts` (16); `tests/e2e/connected-email.spec.ts` (10): catch-up, resume with throttling, access removed mid-import, nothing in the logs. Mock Google: change history, metadata, throttling, revoke an account.

## Connected Email Import (Gmail): Phase 4, optional ongoing sync ✅ (2026-12-02, local; not committed)

Phase 3 is live (`75aea5c`).

| Item                                                                                                                                                                   | Where                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Switch (off by default), Check now (once a minute), status; schedule due checks (10 min); a check = change history since the checkpoint, reusing the import's catch-up | `lib/email-connections/sync.ts`, `import.ts` (`runSyncBody`, `runActiveJobs`, `catchUp` generalised) |
| Cron: queue due checks, then run imports and checks                                                                                                                    | `app/api/cron/gmail/route.ts`                                                                        |
| UI: "New emails" card with the switch, last checked result, Check now                                                                                                  | `components/settings/gmail-sync.tsx`, `app/(app)/settings/email/page.tsx`                            |
| Actions: set sync, check now, follow a running check                                                                                                                   | `app/actions/email-connections.ts`                                                                   |
| Audit: `gmail.sync_on`, `gmail.sync_off`                                                                                                                               | `lib/audit.ts`                                                                                       |

Tests: `tests/e2e/connected-email.spec.ts` now 13 (3 for sync). Ran the Gmail and accessibility specs only (no shared code changed, per the owner's test-scope rule).

## Connected Email Import (Gmail): Phase 5, operations ✅ (2026-12-02, local; not committed)

Privacy policy, terms and landing wording are live (`6b517f4`).

| Item                                                                                                                                       | Where                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Reading with the current or previous key during a key change (`DATA_ENCRYPTION_KEY_PREVIOUS`, optional)                                    | `lib/crypto.ts` (`decryptAny`, `reencrypt`), `lib/env.ts` (`decryptionKeys`), readers in `process.ts`, `review.ts`, `connections.ts` |
| Re-encryption script: dry run by default, counts only, skips values already on the new key, refuses identical or malformed keys            | `scripts/rotate-encryption-key.ts`, `lib/key-rotation.ts`                                                                            |
| Operations notes: cron jobs, stuck imports and checks, safe SQL, nudging/stopping a job, changing the key, checking Gmail revocation, logs | `OPERATIONS.md`                                                                                                                      |

Tests: `tests/unit/key-rotation.test.ts` (5); unit 374/374; full browser suite (the email pipeline's readers changed): 86 passed, 0 failed, 50 skipped.

Docs moved to `docs/` (owner's request); `README.md` and `AGENTS.md` stay in the root, and the README links every doc.

## Dark theme: standard black and grey in the app (2026-12-02, local; not committed)

The owner didn't like the green-tinted dark theme in the app. The app's dark palette is now the standard neutral one (near-black background, grey cards, white buttons, grey borders); status colours keep their hues. The public pages (landing, privacy, terms) keep the original blue-teal dark look through a wrapper (`app/(marketing)/layout.tsx` + `.dark .brand-theme` in `app/globals.css`), with a matching browser-bar colour. Also: the landing FAQ section got its missing top spacing below the install band.

## Next: Phase 7 — Launch
