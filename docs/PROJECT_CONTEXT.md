# KeepTrack — project context

This file brings another assistant (e.g. ChatGPT) or a new coding session up to speed on KeepTrack, so it can help think through the next features. It describes the product, the decisions already made, how the system works today, its known limits and the open questions. It is committed to the repository so it's the same on every device the owner works from; keep it free of private details (keys, email addresses, forwarding addresses, real order numbers). State as of 17 Dec 2026.

---

## 1. The product in one paragraph

KeepTrack is a web app (installable PWA) for people in India who shop online. It tracks every order **from "ordered" to "delivered", and from "returned" to "refund received"**, and reminds people before a return window closes, so they don't lose money on things they meant to send back. Users can **connect Gmail** (optional, read-only) to import order emails, **forward** order emails to a personal KeepTrack address (or let a Gmail filter forward them automatically), share a screenshot, or add an order by hand. KeepTrack reads the email, creates or updates the order, works out the return deadline, and walks each item through return → pickup → refund (or replacement), with one-tap buttons and notifications.

**Core promise (the differentiator):** no inbox access unless you choose it. Forwarding needs no access at all; connecting Gmail is optional and read-only, searches only for order emails, and can be disconnected any time. Raw emails are deleted right after reading, and users can export or delete everything at any time.

**Status:** live for one user (the owner), working end to end on real orders (Amazon, Flipkart and Shopify brand stores). Not yet open to others (see §9).

---

## 2. Main user flows

1. **Sign up** with an email link (a code is included for the installed app). A personal forwarding address is created.
2. **Get emails in:** connect Gmail (optional, read-only) and import the last 6 months or everything, optionally with automatic checks for new order emails; or forward an order email by hand, or set up a Gmail filter that auto-forwards order emails from known store domains (Amazon, Flipkart, Myntra, AJIO, Nykaa, Croma, Meesho, Shopify stores, Apple, IKEA) with order-ish subjects. The app shows Gmail's forwarding confirmation link inside the setup page.
3. **Email → order:** the email is read, matched to an existing order or turned into a new one, or put in **Review** if it can't be placed safely.
4. **Track:** the dashboard has five tabs: **On the way · Delivered · Returns & refunds · History · Review**.
5. **Return / refund / replace per item** with buttons; emails about returns and refunds move items along automatically.
6. **Reminders:** return window closes in 3 / 1 / 0 days; "Did your order arrive?"; "Was it picked up?"; "Did the refund arrive?". Push to all devices, email fallback, quiet hours.
7. **Other inputs:** share a screenshot of an order from any shopping app (Android share target) or upload one/PDF; it's read on the device (OCR) and shown as an editable draft.
8. **Account:** export everything (JSON + CSV zip), delete the account completely, light/dark theme.

---

## 3. Fixed decisions and constraints

- **Privacy:** no inbox access by default. Optional, owner-approved (1 Dec 2026): the user may connect one Gmail account read-only for importing order emails (Connected Email Import); forwarding stays the default and fully supported; raw email encrypted at rest and deleted after processing (max 24 h); subjects stored only as a hash; personal details redacted before any AI call; what Review needs is kept encrypted for 30 days.
- **No AI by default:** an Anthropic API key isn't configured, so all email reading is rule-based ("generic extractor"). An AI fallback (Claude, with daily per-user and global caps) is built and unit-tested but switched off. Features should work well without AI.
- **Never guess:** an email that could belong to two orders goes to Review; it's never merged automatically. Older emails never move an order backwards. Fields the user edited are never overwritten by emails.
- **Hosting cost:** Vercel Hobby (free) + Neon Postgres (free tier) + Resend (inbound and outbound email). Vercel Hobby allows only one daily cron, so the other scheduled jobs run from an external free cron (cron-job.org), live since 7 Dec 2026: `/api/cron/reminders` every 15 min, `/api/cron/retry` every 5 min, `/api/cron/gmail` every 10 min, each sending `Authorization: Bearer <CRON_SECRET>` (production has its own secret, separate from local `.env`).
- **Process:** every commit, push, deploy and production migration needs the owner's explicit approval. New external services or dependencies need approval. Production migrations are run by the owner before the push (pushing to `main` deploys to production automatically).
- **Deliberately excluded / on hold:** warranty claims (excluded by the owner); warranty tracking (built, hidden behind a feature flag); receipt file storage (on hold).
- **Out of scope (for now):** SMS / bank / UPI reading; native apps (PWA only); WhatsApp reminders; family sharing; price-drop / cashback / affiliate; sending emails on the user's behalf; multi-language UI; payments.

---

## 4. Tech stack

- **Framework:** Next.js 16.4 (App Router, Turbopack, Cache Components / partial prerendering), React 19.3, TypeScript.
- **UI:** Tailwind CSS v4, shadcn/ui (Base UI), lucide icons, sonner toasts, next-themes (light / dark / system). Dark mode: neutral black and grey in the app; the public pages keep a blue-teal dark palette (`.brand-theme` wrapper in `app/(marketing)/layout.tsx`).
- **Data:** PostgreSQL (Neon in production, Docker locally), Drizzle ORM with SQL migrations, zod validation.
- **Auth:** Auth.js v5 (email magic link + sign-in code; Google sign-in wired but untested).
- **Email:** Resend (inbound webhooks signed with Svix; outbound magic links and reminder fallbacks). A Postmark inbound format is also supported.
- **Reading:** html-to-text, unpdf (PDF text), tesseract.js (on-device OCR for screenshots), heic-convert, Anthropic SDK (off).
- **Notifications:** Web Push (VAPID, via `web-push` for encryption), service worker with notification action buttons.
- **Tests:** Vitest (488 unit tests), Playwright (177 browser tests across phone and desktop, some desktop- or phone-only, including axe accessibility checks in light and dark, a Google/Gmail mock and a fake NVIDIA AI API). The full browser suite runs for shared-code changes and feature milestones; otherwise the feature's own specs + accessibility.

---

## 5. Architecture overview

```
Gmail filter / manual forward ──► Resend inbound ──► POST /api/inbound/email
                                                    (verify signature, dedupe, store encrypted raw)
                                                          │
                                                          ▼
                                      lib/ingest/process.ts (also retried by /api/cron/retry)
     unwrap forward → html-to-text → match store by sender domain → classify (rules)
     → read fields (store template → AI if enabled → generic extractor)
     → for each order in the email: applyOrder()
             find the order: same store + order number; else pickMatch() on secondary signals
             planMerge(): create / update / review (pure, unit-tested)
             write purchase + items + item journey steps + history events (one transaction)
             recompute deadlines, status, reminders
     → finish: raw email deleted; Review data saved (encrypted) if needed

Web app (server components + server actions) ── lib/purchases/service.ts (all writes for the user)
Reminders: lib/reminders/schedule.ts (plan) → reminders table → /api/cron/reminders (send, every 15 min)
Daily /api/cron/cleanup: purge raw emails > 24 h, expire Review data > 30 days, recompute open purchases
```

The system design concepts used (queues, leases, idempotency, checkpoints, encryption, etc.) are listed in `docs/SYSTEM_DESIGN.md`. Flow charts of the app, email reading and returns are in `docs/WORKFLOW.md`.

Pure logic lives in small, heavily tested modules: `lib/deadlines/compute.ts` (return windows), `lib/purchases/journey.ts` (item state machine), `lib/ingest/merge.ts` (email merge rules), `lib/ingest/generic-extract.ts` (reading), `lib/reminders/schedule.ts`.

---

## 6. Data model (Postgres)

- **users** (timezone, reminder hour, currency, email-reminder toggle, Gmail setup state), Auth.js tables (**accounts, sessions, verification_tokens**).
- **forwarding_addresses**: one per user; retired addresses are never reused.
- **stores** + **store_category_policies**: known stores, sender domains, verified return policies (default window, counts from delivery or order, per-category windows, non-returnable categories).
- **purchases**: store, order number, order date (+ "estimated" flag), currency, total, status (`active / returned / kept / cancelled / expired`), shipping status (`ordered → shipped → out_for_delivery`), delivery date (+ estimated), stage dates, return window (days + source), non-returnable, notes, `user_edited_fields`, review flags, soft delete.
- **purchase_items**: name, quantity, unit price, category, warranty fields, and the **per-item journey**:
  - decision `item_status`: `active` (undecided) / `kept` / `returned` / `cancelled`
  - `return_type`: `refund` / `replacement`
  - `return_stage`: `requested → pickup_scheduled → picked_up → refund_started → refunded`, or `… → replacement_shipped → replaced`, or closed as `rejected` / `cancelled`
  - dates for each step, refund amount, refund expected-by, return closed date.
- **purchase_events**: order history (created, fulfillment, delivered, return steps, edits, email matched), with source (email / user), date, before → after, linked item and email.
- **inbound_emails**: provider id, sender domain, subject hash, encrypted raw (deleted after processing), status (`pending / processing / parsed / needs_review / ignored / failed`), email type, review reason, encrypted review data, linked purchase.
- **reminders**: kind (`return`, `delivery_check`, `pickup_check`, `refund_check`, plus warranty / legacy kinds), send time, channel used, sent / cancelled; de-duplicated by a label per purchase.
- **email_connections** (one active Gmail per user: Google account id, address, encrypted access/refresh tokens, status `connected / expired / revoked / disconnected`, sync on/off (off by default), history checkpoint) and **email_sync_jobs** (historical or incremental runs with counts and a page-token checkpoint; one active per connection). `inbound_emails.source` is `forward` or `gmail`.
- **push_subscriptions**, **audit_log**, **rate_limits**; **documents**, **claims**, **claim_events** exist in the schema but are unused (on hold / excluded).

---

## 7. Key rules (how it behaves today)

**Return window** (first that applies): user's own → stated in the email → store's per-category policy → store default → **7-day estimate** (labelled "our estimate"). Counts from delivery (or order date where the store says so); estimated until delivery is confirmed. Verified policies exist for Flipkart (per category), Nykaa, IKEA, Apple and Best Buy; Amazon, Myntra, AJIO and Croma still use the estimate because their policy pages blocked automated checking.

**Order stages:** Ordered → Shipped → Out for delivery → Delivered, from emails (forward only) or buttons. An order past its expected date counts as delivered for the return window.

**Item journey:** steps only move forward (skipping allowed); Undo resets. Asking for a return isn't "returned": an item becomes `returned` only once it's picked up or the refund has started (refund path); replacements come back into use with a fresh return window. "Cancel return" (before pickup) and "Store rejected it" put the item back in use. Refund expected 7 days after it starts; flagged late after that. A cancelled order tracks its refund, or "Nothing was paid" (cash on delivery) closes it. The suggested refund is the item's share of the order total (discounts and shipping spread by list price). Partial returns: each item independent.

**Email matching:** same store + order number first; otherwise a re-sent confirmation (same date ±1 day and total) or a status email naming the same item; a shipping update fits the one matching order still on its way. Two or more fits → Review (`ambiguous_order_match`). Unmatched cancel/return/refund email → Review (`unmatched_order`). No order number, items, or amount + date → Review (`insufficient_order_identity`). Unreadable → Review (`critical_extraction_failure`). Gaps in a known order (no item names, low confidence) are flagged on the order, not sent to Review.

**Review actions:** add to one of your orders (shortlist or the store's recent orders), add as new order (prefilled form), ignore (deletes what was read).

**Reminders:** return T-3 / T-1 / T-0 (none while a return is under way); delivery check (day after expected delivery, or 5 days after ordering when unknown); pickup and refund checks; quiet hours 22:00–08:00; digest when several are due; push → email fallback.

---

## 8. Reading emails without AI (generic extractor)

- Type from subject/body rules (refund, return, cancelled, out for delivery, delivered, shipped, invoice, order confirmation; newsletters and OTPs ignored).
- Order number: "Order #…", "Order ID …" (needs a digit; 4-character numbers only after "#", for Shopify).
- Items: product photo caption repeated as the next line (Amazon, Flipkart), "Name × 1" lines with prices (Shopify), or the subject.
- Total: first non-zero "Total / Amount paid…" (skips "Subtotal" and "Total paid today ₹0.00").
- Dates: "Ordered on / placed on", "Delivery by / Arriving tomorrow"; a confirmation's own date stands in for a missing order date.
- Category guessed only from unmistakable words (to pick per-category windows).
- Known gap: no store-specific templates yet (need 3+ real anonymized emails per store); return/pickup/refund emails from real stores have not been sampled yet.

---

## 9. Current status and limits

**Working live:** everything in §2, verified on real Amazon, Flipkart and two Shopify-store orders.

**Recent fix (1 Dec 2026):** the Settings timezone list is built on the server (Node and browsers name India's zone differently, which caused a hydration error).

**UI changes (2 Dec 2026):**

- **Settings in tabs**, kept in the URL (`/settings?tab=general|email|notifications|account`, default General):
  - General: appearance, install the app.
  - Email import: forwarding address, connected email, Gmail auto-forward, developer tools (dev only).
  - Notifications: push for this device, reminders & preferences (hour, timezone, currency, email fallback; one Save button).
  - Account: email, timezone, currency; your data (download, delete).
  - All panels render once on the server; switching only changes the URL (no refetch). An amber dot on Notifications means push is off on this device. Log out sits next to the Settings title, on every tab.
- **Setup (`/onboarding`) in tabs:** Connect Gmail (first, only when Gmail import is configured), Forward emails, Auto-forward (amber dot while Gmail's confirmation waits), Add by hand. "Get reminders on your phone" sits below the tabs. Links from Settings and the empty dashboard open `?tab=auto-forward`.
- **Shared tab pieces:** `components/tabs-view.tsx` (look + keyboard) and `components/url-tabs.tsx` (adds `?tab=`).
- **Landing page:**
  - Hero: "Every order tracked. Every return deadline remembered."
  - "Get your orders in without typing" (`#setup`) with in-page tabs (no URL change): Connect Gmail / Gmail filter / Other email apps.
  - Content checked against the code: return reminders are 3 days, 1 day and the last day (`RETURN_OFFSETS`), not 7/3/1; refund follow-up step and a Connect Gmail card added; more FAQ answers.
- **SEO:** `lib/site.ts` (name, title, description, `siteUrl()` from `AUTH_URL`, so an own domain needs no code change); metadataBase + Open Graph/Twitter in the root layout; canonical links; `app/robots.ts`; `app/sitemap.ts`; share image `app/opengraph-image.tsx` (next/og); JSON-LD (WebApplication + FAQPage) on the landing page; the signed-in app is noindex.

**Phase 7, AI email understanding (started 8 Dec 2026):** the existing Claude fallback becomes a provider-neutral step (`lib/ingest/ai/`) that classifies and extracts in one call. NVIDIA, Groq and Claude plug in through one interface, chosen by `EMAIL_AI_PROVIDER`. The order engine (`pickMatch` → `planMerge` → `applyOrder`) still decides everything. The free NVIDIA API trial forbids production use and personal data, and may use inputs to improve NVIDIA's models, so it's for synthetic test emails only and is refused in production by default. Plan: `docs/AI_EMAIL_UNDERSTANDING_PLAN.md`; progress: `docs/AI_EMAIL_PROGRESS.md`. Built on branch `feature/ai-email-understanding` (7A–7C: provider layer, wired into email processing, payment emails match-only, unclear emails to Review; 7D: 40 labelled synthetic emails in `tests/fixtures/ai-eval/` and `scripts/eval-email-ai.ts`, dry run free, `--yes` to call the AI; an email with an order number is never ignored on the AI's word; NVIDIA runs with thinking off and `json_object` output by default); merged to `main` on 9 Dec 2026 (PR #1). 7E: shadow mode (`EMAIL_AI_SHADOW=true`) records what the AI would have done in `email_ai_shadow` (migration `0011_ai_shadow`, no email content, deleted after 30 days) while the rules decide; `scripts/shadow-report.ts` compares; a second e2e app server on port 3101 runs in shadow mode. Groq (`EMAIL_AI_PROVIDER=groq`) shares an OpenAI-compatible adapter with NVIDIA; on the synthetic eval Qwen 3.8 27B, GPT-OSS 20B and 120B all matched NVIDIA's accuracy and were faster (results in the progress file); the eval has `--delay-ms` for free-tier limits. The owner declined self-hosted models (Ollama). Only physical products are tracked: emails from ticket, travel, ride, food-delivery and newsletter senders (`lib/ingest/not-tracked.ts`) are ignored before the rules or the AI, and the AI is told bookings and services are UNRELATED. Owner decisions: production will use Groq with `qwen/qwen3.8-27b` (replacing the earlier free-NVIDIA-trial choice; free tier ≈ 4 emails a minute, paid tier if that's too low), and there's no Settings toggle for AI reading for now.

**Build needs no settings (9 Dec 2026):** the production build of the Phase 7 merge failed on Vercel because `DATABASE_URL` and `AUTH_SECRET` didn't reach the build, although both are set for Production (cause not found). The build no longer reads settings or the database: `listStoreOptions`, the Gmail connect/callback routes, the cron routes and `/settings/email`'s Gmail check call `connection()` first, so they run only per request. `next build` now passes with no environment variables at all; the route table is unchanged. Keep it that way: anything that reads `env()` or the database must run after a request-time API (`cookies()`, `searchParams`, `connection()`).

**AI settings can't stop the app (9 Dec 2026):** after the merge, a mistyped `EMAIL_AI_PROVIDER` in Vercel made every request fail (sign-in and crons included) until it was fixed and the site redeployed. AI settings are now read forgivingly (`cleanSetting` in `lib/env.ts`): quotes, a trailing `# comment`, spaces and case are ignored; an unreadable provider means AI off, an unreadable `EMAIL_AI_SHADOW` keeps shadow mode on, and bad output modes or URLs fall back to defaults, each with an `[env]` warning in the logs (names only). Other settings stay strict.

**Order number on the next line (9 Dec 2026):** two Urbano Fashion return emails ("Order ID #U881542") weren't matched to their order: the 8 Dec one created a second order without a number, the 9 Dec one went to Review. The sentence form already parsed, so the likely cause is a layout that puts the number on the line under its label (`<div>Order ID</div><div>#U881542</div>`, or a table's first column); the raw emails were already deleted, so this wasn't confirmed. `findOrderNumber` (`lib/ingest/generic-extract.ts`) now also reads that layout, with an explicit label (ID / No. / Number / #) and at most one blank line between, plus the usual digit check; 4-character numbers still need a "#" right before them.

**Return emails, one step at a time (10 Dec 2026):** any email saying "refund" used to start the refund, and "refund request received" even finished it. `readReturnProgress` (`lib/ingest/return-progress.ts`) now reads request / pickup scheduled / picked up from the wording, sentence by sentence, ignoring "once…", "after…" and footers; only then does the old refund handling apply. "Initiated and will be credited in 5 days" now means started, not received (`isRefundCompleted`, same file). A pickup without a stated day (a full date, today, tomorrow or "out for pickup") stays "requested", because the day drives the pickup reminder. Review keeps what was read, so adding the email by hand applies the same step (emails already in Review before this change don't have it).

**Same order number, store spelled differently (10 Dec 2026):** when the exact store name doesn't match, an order with the same number also matches if its store name equals the email's store name or sender domain once spaces, punctuation and endings like ".com" are ignored (`isSameStore` in `lib/ingest/store-match.ts`). The number alone never matches (small shops all count from #1001); two fits go to Review.

**Simpler order page (11 Dec 2026):** the order page shows only what's needed now: name, store and price; delivery progress (one line once delivered); the return deadline after delivery, hidden during a return; and the next return steps. A return in progress shows the steps done plus the next one, and two buttons (next step and "Got the refund"); skipping ahead, Cancel return, Store rejected it and Undo sit under "More options". Order number, dates, how the return window was worked out, notes, serial numbers, stored emails and history are under a collapsed "Order details". A one-item order has one card for its return (no repeated name).

**Analytics page (17 Dec 2026):** `/analytics`, in the main navigation beside Dashboard. "Right now" (refunds still to come, value still returnable) ignores the period; the rest covers this month, the last 3, 6 or 12 calendar months or all time (`?period=`, default 12; this month also says how spending compares with the same day last month): spent / ordered / refunded, a spending chart by month (by year beyond 24 months) with a table of the numbers, spending by store and category, items returned, average refund and delivery time, and the biggest orders. Rules (`lib/analytics/compute.ts`, pure and unit-tested): spent = ordered − refunds received; refunds count in the month the order was placed; cancelled orders and items aren't counted; currencies are never added together (`?currency=` when there are several); orders without an amount are left out and the page says how many. Charts are plain HTML and CSS, no chart library.

**Dashboard search (3 Dec 2026):** a search box above the dashboard lists finds purchases by store, any item name or order number (order numbers also match without dashes or spaces). Every word must match, in any order; case and accents are ignored. Results come from every list (on the way, delivered, returns, history), grouped under the list they're in. The query lives in `?q=` (survives refresh and back); it updates as you type, `/` focuses the box, Escape clears it. Matching is in memory over the dashboard's purchases (up to 500, newest first): `lib/purchases/search.ts`, box in `components/purchases/dashboard-search.tsx`. Review emails are not searched.

- **Dark theme:** the app uses neutral black and grey; public pages keep the blue-teal look.
- Connect Gmail only works for Google test users until Google verification is done.

**Not yet verified on real devices/accounts:** push on a real Android phone and an installed iPhone app; Android share sheet; Google sign-in; AI reading with a real key.

**Blocking a wider launch:**

- No own domain: sign-in and reminder emails can only reach the owner's own address (Resend restriction without a verified domain); forwarding addresses use Resend's subdomain.
- Privacy policy and terms are drafts (contact email and review needed).
- No error tracking (Sentry suggested, needs approval).
- Some store policies unverified (Amazon, Myntra, AJIO, Croma).
- No usage monitoring (parse success rate, Review rate, reminder delivery).

---

## 10. Ideas already on the list

- **In progress: Connected Email Import.** Phase 1 (connect / disconnect Gmail, one account per user, tokens encrypted, revoke on disconnect and account deletion) deployed 2 Dec 2026 and tried live locally. Phase 2 (historical import: last 6 months / all, explicit confirm, scan then read **oldest first**, batches via `after()` + progress polling + `/api/cron/gmail`, cancel, summary) deployed 2 Dec 2026 (`4f3c8d7`; hidden on production until GMAIL_OAUTH_CLIENT_ID/SECRET are set in Vercel). Rule: imported orders older than 30 days with no delivery email count as delivered (5 days after ordering) so they don't trigger "Did it arrive?". Phase 3 (hardening) built locally 2 Dec 2026: a catch-up via Gmail's change history reads order emails that arrived during the import (personal mail is filtered out and never recorded); imports resume after a dead batch; Google throttling and access removed mid-import are handled; cron batches stay under 25 s; a test checks no email details reach the logs. Phase 3 live (`75aea5c`). Phase 4 (optional "Automatically check Gmail for new order updates", off by default; every ~10 min via `/api/cron/gmail` from the saved checkpoint, never back-fills; "Check now"; a forgotten checkpoint is recovered by a short search and reported) live since 2 Dec 2026 (`5327ea2`). Automatic checks run from the cron-job.org Gmail job (live since 7 Dec 2026; each user still turns checking on in Settings), and stop weekly while the Google app is in Testing mode. Phase 5 started 2 Dec 2026: privacy policy, terms, landing and Settings wording updated for optional Gmail (incl. Google's Limited Use statement), signed off by the owner and live. Still needed for Google verification: an owned domain, a contact email, logo, demo video, and the CASA security assessment. Encryption-key changes are supported (`DATA_ENCRYPTION_KEY_PREVIOUS` + `scripts/rotate-encryption-key.ts`), and `docs/OPERATIONS.md` covers cron jobs, stuck imports and key changes. All docs live in `docs/`. Optional Gmail connection (OAuth, `gmail.readonly`), historical import (6 months or all, explicit confirmation), optional ongoing sync (off by default). Messages enter the existing pipeline as `inbound_emails` rows (`source = gmail`, pointer only, content fetched at processing time), so matching, merge rules and Review are reused unchanged. Forwarding stays fully supported. This relaxes the "no inbox access" promise to "no inbox access unless you choose to connect Gmail". Public use needs Google verification and a CASA security assessment. Full plan: `docs/CONNECTED_EMAIL_PLAN.md`.
- Store-specific readers for the top stores; read real return/pickup/refund emails (needs samples).
- Late-refund follow-up ("a week late: contact the store", with the store's support link).
- Monthly summary: spent, returned, refunds pending, money saved by returning on time.
- Refund timelines per payment method (UPI / card / bank / store credit); mark a refund as store credit.
- New forwarding address; choose which reminders to get; more than one forwarding address.
- Learn return policies for new Shopify stores from their emails.
- On hold: receipt/invoice storage; warranty tracking.

**Success metrics in the plan:** ≥ 85% of forwarded emails read without Review for top stores; forward → visible in < 30 s; reminder delivery ≥ 98%; weekly users who forwarded ≥ 1 email; "money saved" (items returned before the deadline) shown to users as the growth hook.

---

## 11. Working on another device

- Clone the repo, `npm install`, copy `.env.example` to `.env.local` and fill in the values (secrets are never committed; take them from Vercel or the other device).
- Local database: `npm run db:up` (Docker Postgres on port 5434), then `npm run db:migrate`.
- Browser tests use their own server on port 3100 (`.next-e2e`) plus mock Resend and Google servers; Docker must be running. See `README.md` and `docs/OPERATIONS.md`.
- Done 7 Dec 2026: cron-job.org jobs (reminders, retry, Gmail) all answering 200 on production.
- Still to do on the owner's side: an own domain and contact email, Google verification + CASA for public Gmail import.

---

## 12. Questions worth thinking about

1. What should come before inviting the first 10–50 users: own domain, onboarding polish, monitoring, or more stores read perfectly?
2. How to grow without inbox access: what makes forwarding (or the Gmail filter) feel effortless enough?
3. Which returns/refund pain matters most in India (COD orders, store credit vs. money back, pickups that never happen, partial refunds)? What would users pay for, if anything?
4. How to show "money saved" credibly, and what it should count.
5. How to learn store return policies and email formats at scale without AI costs or reading inboxes.
6. Is a lightweight AI fallback worth turning on (cost caps are built), and for which cases only?
7. What should the dashboard look like once someone has 100+ orders (search, filters, per-store views)?
