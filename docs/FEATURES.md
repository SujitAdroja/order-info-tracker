# KeepTrack — feature checklist

What KeepTrack does today, what still needs checking on real devices, and what we could build next.
Last updated: 2 Dec 2026 (production: `6b517f4`; this update ships with the encryption-key work).

**Legend:** `[x]` built and live · `[ ]` not built yet · _needs checking_ = built and tested, not yet tried on a real device or account.

---

## Part 1 — Built and live

### Sign-in and account

- [x] Sign in with an email link (the email also carries a code you can type into the installed app)
- [x] Google sign-in (set up, but not tested yet; it needs Google login keys)
- [x] Your own forwarding address, created on first sign-in (e.g. `u-xxxxxxxx@…`)
- [x] Timezone detected on first sign-in; change it, the reminder hour and email reminders in Settings
- [x] Download all your data (JSON + CSV: purchases, items, reminders, order history, email history)
- [x] Delete your account: everything is removed; your forwarding address is retired and never reused

### Getting order emails in

- [x] Forward any order email to your address by hand
- [x] Gmail auto-forward setup page with a ready-made filter (Amazon, Flipkart, Myntra, AJIO, Nykaa, Croma, Meesho, Shopify stores, Apple, IKEA)
- [x] Gmail's forwarding confirmation shows up in the app as a "Confirm forwarding in Gmail" button
- [x] "Forwarding is working" shown once the first auto-forwarded email arrives
- [x] "Add to contacts": download your forwarding address as a contact card (.vcf)
- [x] Emails received through Resend (signed and checked); duplicate deliveries ignored

### Reading emails (no AI key needed)

- [x] Works out the email type: order placed, shipped, out for delivery, delivered, cancelled, return, refund
- [x] Reads the order number, items (with quantity and price), total, order date, delivery date and stated return window
- [x] Handles Amazon (hidden characters around order numbers), Flipkart (product photo captions) and Shopify stores ("Name × 1" lines)
- [x] Shopify's short order numbers ("Order #1042")
- [x] Reads PDF invoices attached to emails
- [x] Ignores newsletters and other non-order emails (and tells you if you forwarded one by hand)
- [x] Gmail verification emails never create a purchase
- [x] AI reading (Claude) built and tested, **switched off** until an API key is added; with daily limits and personal details removed first

### Matching emails to orders

- [x] Same order number + store → updates that order (forwarding twice never creates a duplicate)
- [x] No order number → matched by the same item from the same store, or the same date and total
- [x] A shipping update fits the one order of that item still on its way
- [x] Never merges on a guess: two possible orders → Review
- [x] Older emails never move an order backwards (a late "shipped" can't undo "delivered")
- [x] Details you edited are never overwritten by a later email
- [x] A missing order date uses the email's date, shown with "~"

### Review (only emails we can't place safely)

- [x] Review tab (fifth tab), listing emails only, with the reason in plain words
- [x] Reasons: about an order we don't have · could be more than one order · can't tell which order · couldn't read it
- [x] Shows what we read: store, subject, order number, date, amount, items
- [x] **Add to this order**: pick from the possible orders, or the store's recent orders
- [x] **Add as new order**: a form filled with what we read; edit, then save
- [x] **Ignore**: removes it and deletes what we read
- [x] What we read is kept encrypted for 30 days after the raw email is deleted
- [x] A normal email sequence (placed → shipped → delivered → return → refund) never needs Review

### Order tracking (ordered → delivered)

- [x] Stages: Ordered → Shipped → Out for delivery → Delivered, from emails or by tapping
- [x] "Mark as delivered" asks the date (the return window counts from it); "Not delivered yet?" undoes it
- [x] Expected delivery date shown; "running late?" when it passes, with a "Not yet" button
- [x] An order past its expected date counts as delivered so its return window starts

### Returns, refunds, replacements (per item)

- [x] Return for refund: requested → pickup scheduled → picked up → refund started → refund received
- [x] Replace: requested → pickup → picked up → replacement shipped → replacement delivered (the return window restarts)
- [x] Steps can be skipped, never reversed; **Undo** resets an item
- [x] Asking for a return isn't "returned": an item counts as returned only once picked up or refunding
- [x] **Cancel return** (before pickup) and **Store rejected it**: the item is yours again
- [x] Partial returns: each item has its own journey; the others keep their countdown
- [x] Refund amount suggested from what you paid (discount and shipping shared out); you can change it
- [x] Refund expected 7 days after it starts; flagged as late after that
- [x] Cancelled order: tracks the refund, or **Nothing was paid** (cash on delivery) closes it
- [x] **Keeping it**: no more return reminders for that item
- [x] Whole-order buttons when an order has several items ("Return all", "Keeping all")
- [x] Emails move items along too (cancel, return, refund started, refund received)

### Return windows and deadlines

- [x] Priority: your window → the email's → the store's per-category policy → the store's default → 7-day estimate
- [x] Verified policies for Flipkart (per category), Nykaa, IKEA, Apple, Best Buy
- [x] Unknown window → 7 days, labelled "our estimate" (never sends the order to Review)
- [x] Counts from delivery (or the order date where the store says so); estimated until delivery is confirmed
- [x] Countdown chips: red ≤ 3 days, amber ≤ 7, "~" for estimates; "Final sale" for non-returnable
- [x] Month-end, leap years, timezones and daylight saving handled
- [x] Orders expire automatically when nothing is left to track (never while a return is under way)

### Dashboard

- [x] Tabs: **On the way · Delivered · Returns & refunds · History · Review**, each with a count
- [x] Opens on the first tab with something in it
- [x] Returns & refunds shows the total still to come back ("₹2,499 in refunds still to come back")
- [x] One-line link to Review on the other tabs while emails wait

### Purchase page

- [x] Order progress, deadlines, per-item return journey with dates, details, the emails it came from
- [x] **History**: every change with its date, "from an email" or "by you"
- [x] Edit (store, dates, return window, items, notes) and delete (with confirmation)

### Adding purchases other ways

- [x] Add by hand (several items, item categories)
- [x] Same order number from the same store can't be added twice
- [x] Share a screenshot from any shopping app (Android, installed app) or upload one (iPhone, desktop)
- [x] On-device text reading (OCR) of screenshots; nothing is stored; HEIC photos converted
- [x] Shared PDFs and text; picks among several orders; spots duplicates (update existing or add anyway)

### Reminders and notifications

- [x] Return window closes in 3 days / 1 day / today
- [x] "Did your order arrive?", "Was it picked up?", "Did the refund arrive?"
- [x] Action buttons in the notification (Arrived / Not yet, Picked up, Refund received, Keeping it…)
- [x] Push to every device; email when no device has push; several at once → one digest
- [x] Quiet hours 22:00–08:00; reminder hour of your choice; reminders change when the order changes

### App, offline and access

- [x] Light and dark themes: Light / Dark / System (follows the phone or computer), at the top right on desktop and under Settings → Appearance on phones; the choice is saved on the device with no flash on load. Dark mode is standard black and grey in the app; the public pages (landing, privacy, terms) keep their blue-teal dark look

- [x] Installable app (Android and iPhone), icons, update prompt, shortcuts
- [x] Works offline: saved dashboard, offline banner, changes paused until back online
- [x] Accessibility: automated WCAG 2.1 A/AA checks pass on every page, in both themes

### Privacy and security

- [x] Raw emails encrypted, deleted after processing (at most 24 hours)
- [x] Email subjects stored only as a hash; personal details removed before any AI reading
- [x] Every page and action checks it's your data; rate limits; audit log
- [x] Landing page, privacy policy and terms (draft)

### Quality

- [x] 374 unit tests and 86 browser tests (phone and desktop); the full browser suite runs for shared-code changes and feature milestones, the feature's own tests otherwise
- [x] Every commit, push and production change only with your approval

---

## Part 2 — Built, needs checking on real devices or accounts

- [ ] Push notifications on a real Android phone and an installed iPhone app (iOS 16.4+)
- [ ] "Share to KeepTrack" from a real Android phone (screenshots, HEIC photos)
- [ ] Installability check (Lighthouse) on the live site
- [ ] The 15-minute reminder sender on cron-job.org is set up and running
- [ ] Google sign-in (needs Google login keys)
- [ ] AI reading of emails and screenshots with a real API key (only tested with stand-ins)
- [ ] A real Urbano / TIGC "shipped" and "delivered" email attaches to the right order

---

## Part 3 — What we can build next

### Needed before inviting other people

- [ ] **Own domain** for the site, the forwarding addresses and outgoing email (SPF/DKIM/DMARC). Today sign-in and reminder emails only reach your own account.
- [ ] Contact email in the privacy policy and terms, and a final review of both
- [ ] Real support address for push notifications (instead of the generic one)
- [ ] **Error tracking** (Sentry): needs your OK, it's a new outside service
- [ ] Re-check store return policies by hand: Amazon.in/.com, Myntra, AJIO, Croma (their pages blocked automated checks)
- [ ] Monitoring: how many emails are read fully, how many go to Review, reminder delivery rate, AI cost per day
- [ ] Landing page waitlist / sign-up flow

### Connected Email Import (Gmail): see `CONNECTED_EMAIL_PLAN.md`

- [x] Connect one Gmail account (Google OAuth, read-only, optional, disconnect any time); live
- [x] Import past orders: last 6 months or all history, only after you confirm; progress, cancel and summary; live, catches emails that arrive mid-import, resumes after interruptions
- [x] Imported emails go through the same reading, matching and Review as forwarded ones, oldest first, with no duplicates; old orders with no delivery email count as delivered
- [x] Optional ongoing sync for new order emails (off by default; "Check now"); live, needs the cron-job.org job to run automatically
- [x] Privacy policy, terms and landing page updated for optional Gmail (incl. Google's Limited Use statement)
- [x] Operations notes and encryption-key changes (`OPERATIONS.md`)
- [ ] Before others can use it: a contact email, an own domain, Google verification and the CASA security assessment

### Reading more emails better

- [ ] Store-specific readers for Amazon, Flipkart, Myntra, AJIO, Nykaa, Croma, Meesho (needs 3+ real emails each, personal details removed)
- [ ] Read return, pickup and refund emails from real stores (needs real samples as they arrive)
- [ ] Turn on AI reading for hard emails (needs an Anthropic API key; daily limits already built)
- [ ] Learn new Shopify stores' return policies from their emails

### Returns and money

- [ ] Late-refund follow-up: "Refund is a week late, contact the store" with the store's support link
- [ ] Monthly summary: spent, returned, refunds still pending, money saved by returning on time
- [ ] Refund timeline per payment method (UPI, card, bank, store credit)
- [ ] Mark a refund as store credit / wallet instead of money back

### Account and settings

- [ ] Get a new forwarding address (if the old one gets spam)
- [ ] Choose which reminders you get (return, delivery, pickup, refund)
- [ ] More than one forwarding address (e.g. a family member's orders)

### Optional, on hold (only if you ask)

- [ ] Keep receipts and invoices as proof (encrypted file storage, view links)
- [ ] Warranty tracking (built but hidden; per-item warranty end dates and reminders)
- [ ] ~~Warranty claims~~ (you excluded this)
