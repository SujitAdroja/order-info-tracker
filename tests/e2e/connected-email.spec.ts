import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { E2E_SECRETS, MOCK_GOOGLE_URL } from "../../playwright.config";
import { signUp } from "./helpers";

// Connected email (Gmail), Phase 1: connect, refuse a second account,
// disconnect, and nothing secret leaves the server. Google is a local mock;
// the app runs its real OAuth flow (PKCE + state) against it.
test.skip(({ isMobile }) => isMobile, "connection flows run once (desktop)");
test.use({ timezoneId: "Asia/Kolkata" });

function db() {
  return postgres(
    process.env.DATABASE_URL ??
      "postgres://keeptrack:keeptrack@localhost:5434/keeptrack",
    { max: 1 },
  );
}

const gmailAccount = () => {
  const id = randomUUID().slice(0, 8);
  return { sub: `g-${id}`, email: `shopper-${id}@gmail.example` };
};

/** What the mock Google does on the next consent screen. */
async function nextConsent(
  page: Page,
  control: {
    account?: { sub: string; email: string };
    deny?: boolean;
    dropGmailScope?: boolean;
  },
) {
  const res = await page.request.post(`${MOCK_GOOGLE_URL}/__control`, {
    data: control,
  });
  expect(res.ok()).toBe(true);
}

/** WCAG 2.1 A/AA, as in a11y.spec.ts, light and dark. */
async function axe(page: Page, name: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const summary = results.violations.map(
      (v) =>
        `${name} (${colorScheme}): ${v.id} ${v.nodes[0]?.target.join(" ")}`,
    );
    expect(summary, summary.join("\n")).toEqual([]);
  }
}

async function connect(page: Page) {
  await page.goto("/settings/email");
  await page.getByTestId("connect-gmail").click();
  await expect(page).toHaveURL(/\/settings\/email\?gmail=/);
}

test("connect Gmail, see it in Settings, disconnect: access is revoked, orders stay", async ({
  page,
}) => {
  await signUp(page);
  const account = gmailAccount();

  // Settings offers it as optional; nothing is connected yet.
  await page.goto("/settings?tab=email");
  // Hydrated once the push card has checked this device.
  await expect(page.getByTestId("push-settings")).not.toHaveAttribute(
    "data-status",
    "checking",
  );
  const card = page.getByTestId("connected-email-card");
  await expect(card).toContainText("Optional");
  await card.getByRole("link", { name: "Connect Gmail" }).click();
  await expect(page).toHaveURL(/\/settings\/email$/);
  await expect(page.getByText("read-only", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Nothing is imported until you choose a period"),
  ).toBeVisible();

  await nextConsent(page, { account });
  await connect(page);
  await expect(page.getByTestId("gmail-result")).toHaveText("Gmail connected.");
  await expect(page.getByTestId("gmail-address")).toHaveText(account.email);
  await expect(page.getByTestId("gmail-status")).toHaveText("Connected");

  // Stored encrypted; sync is off by default; nothing imported by itself.
  const sql = db();
  try {
    const [row] = await sql`
      select c.status, c.sync_enabled, c.scopes,
             c.encrypted_refresh_token is not null as has_refresh,
             position(convert_to('rt-', 'UTF8') in c.encrypted_refresh_token) as plain_rt,
             (select count(*)::int from email_sync_jobs j where j.connection_id = c.id) as jobs
      from email_connections c where c.email_address = ${account.email}`;
    expect(row).toMatchObject({
      status: "connected",
      sync_enabled: false,
      has_refresh: true,
      plain_rt: 0,
      jobs: 0,
    });
    expect(row.scopes).toContain("gmail.readonly");

    // The settings page shows it; the HTML never carries a token.
    await page.goto("/settings?tab=email");
    await expect(page.getByTestId("connected-email-card")).toContainText(
      `Gmail connected: ${account.email}`,
    );
    expect(await page.content()).not.toMatch(/\b(at|rt)-[0-9a-f]{24}\b/);

    // Disconnect: asks first, then the explainer is back.
    await page.goto("/settings/email");
    await page.getByRole("button", { name: "Disconnect Gmail" }).click();
    await expect(page.getByText("Orders already imported stay")).toBeVisible();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(page.getByTestId("connect-gmail")).toBeVisible();

    const [gone] = await sql`
      select status, disconnected_at is not null as disconnected,
             encrypted_access_token is null and encrypted_refresh_token is null as no_tokens
      from email_connections where email_address = ${account.email}`;
    expect(gone).toEqual({
      status: "disconnected",
      disconnected: true,
      no_tokens: true,
    });
  } finally {
    await sql.end();
  }
  // Google was told to forget the grant.
  const revoked: string[] = await (
    await page.request.get(`${MOCK_GOOGLE_URL}/__revoked`)
  ).json();
  expect(revoked.some((t) => t.startsWith("rt-"))).toBe(true);

  // Connecting again after a disconnect works.
  await nextConsent(page, { account });
  await connect(page);
  await expect(page.getByTestId("gmail-status")).toHaveText("Connected");
});

test("one Gmail per user: a second account never replaces the first", async ({
  page,
}) => {
  await signUp(page);
  const first = gmailAccount();
  await nextConsent(page, { account: first });
  await connect(page);
  await expect(page.getByTestId("gmail-address")).toHaveText(first.email);

  // Trying to connect again goes nowhere near Google.
  await nextConsent(page, { account: gmailAccount() });
  await page.goto("/api/email-connections/gmail/connect");
  await expect(page).toHaveURL(/gmail=already_connected/);
  await expect(page.getByTestId("gmail-result")).toContainText(
    "Disconnect it first",
  );

  // Even if access lapsed, another account is refused (and its grant revoked).
  const sql = db();
  try {
    await sql`update email_connections set status = 'expired'
              where email_address = ${first.email}`;
    const second = gmailAccount();
    await nextConsent(page, { account: second });
    await page.goto("/settings/email");
    await page.getByRole("link", { name: "Reconnect Gmail" }).click();
    await expect(page).toHaveURL(/gmail=other_account/);
    await expect(page.getByTestId("gmail-address")).toHaveText(first.email);
    const rows = await sql`
      select count(*)::int as n from email_connections
      where email_address = ${second.email}`;
    expect(rows[0].n).toBe(0);

    // The same account reconnecting gets fresh access.
    await nextConsent(page, { account: first });
    await page.getByRole("link", { name: "Reconnect Gmail" }).click();
    await expect(page).toHaveURL(/gmail=connected/);
    await expect(page.getByTestId("gmail-status")).toHaveText("Connected");
  } finally {
    await sql.end();
  }

  // Export lists the connection, never its tokens.
  const res = await page.request.get("/api/me/export");
  const files = unzipSync(new Uint8Array(await res.body()));
  const exported = strFromU8(files["connected_email.json"]);
  expect(JSON.parse(exported).connections[0]).toMatchObject({
    emailAddress: first.email,
    status: "connected",
    syncEnabled: false,
  });
  expect(exported).not.toMatch(/token/i);
});

test("saying no on Google's page, or unticking Gmail, connects nothing", async ({
  page,
}) => {
  await signUp(page);
  await nextConsent(page, { deny: true });
  await connect(page);
  await expect(page.getByTestId("gmail-result")).toContainText(
    "access wasn't allowed",
  );
  await expect(page.getByTestId("connect-gmail")).toBeVisible();

  await nextConsent(page, { account: gmailAccount(), dropGmailScope: true });
  await connect(page);
  await expect(page.getByTestId("gmail-result")).toContainText(
    "permission to read email was unticked",
  );
  await expect(page.getByTestId("connect-gmail")).toBeVisible();

  // A callback without our state cookie (forged or replayed) is refused.
  await page.goto(
    "/api/email-connections/gmail/callback?code=stolen&state=forged",
  );
  await expect(page.getByTestId("gmail-result")).toContainText("didn't match");
  await expect(page.getByTestId("connect-gmail")).toBeVisible();
});

test("deleting the account revokes Gmail and removes the connection", async ({
  page,
}) => {
  const email = await signUp(page);
  const account = gmailAccount();
  await nextConsent(page, { account });
  await connect(page);
  await expect(page.getByTestId("gmail-status")).toHaveText("Connected");

  const revokedBefore: string[] = await (
    await page.request.get(`${MOCK_GOOGLE_URL}/__revoked`)
  ).json();

  await page.goto("/settings?tab=account");
  await expect(page.getByTestId("push-settings")).not.toHaveAttribute(
    "data-status",
    "checking",
  );
  await page.getByRole("button", { name: "Delete my account" }).click();
  await page.getByLabel("Type your email address to confirm").fill(email);
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(page).toHaveURL(/\/\?account=deleted$/);

  const revokedAfter: string[] = await (
    await page.request.get(`${MOCK_GOOGLE_URL}/__revoked`)
  ).json();
  expect(revokedAfter.length).toBe(revokedBefore.length + 1);

  const sql = db();
  try {
    const rows = await sql`
      select count(*)::int as n from email_connections
      where email_address = ${account.email}`;
    expect(rows[0].n).toBe(0);
  } finally {
    await sql.end();
  }
});

// ---------------------------------------------------------------------------
// Phase 2: importing past orders (SYNTHETIC mailbox in the Google mock)
// ---------------------------------------------------------------------------

const DAY = 86_400_000;
const longDate = (d: Date) =>
  d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
const amazonId = () =>
  `403-${String(Math.random()).slice(2, 9)}-${String(Math.random()).slice(2, 9)}`;

function amazonConfirmation(id: string, orderId: string, daysAgo: number) {
  const at = new Date(Date.now() - daysAgo * DAY);
  return {
    id,
    internalDate: at.getTime(),
    date: at.toUTCString(),
    from: "Amazon.in <auto-confirm@amazon.in>",
    subject: `Your order ${orderId} has been placed`,
    html: `<div><h2>Thank you for your order</h2>
<p>Order ID: ${orderId}</p><p>Ordered on ${longDate(at)}</p>
<img src="https://example.com/p.jpg" alt="Steel Water Bottle 1L">
<p>Steel Water Bottle 1L</p>
<table><tr><td>Grand Total:</td><td>₹1,299.00</td></tr></table></div>`,
  };
}

function amazonRefund(id: string, orderId: string, daysAgo: number) {
  const at = new Date(Date.now() - daysAgo * DAY);
  return {
    id,
    internalDate: at.getTime(),
    date: at.toUTCString(),
    from: "Amazon.in <returns@amazon.in>",
    subject: `Refund initiated for your order ${orderId}`,
    html: `<div><p>Order ID: ${orderId}</p>
<p>We've initiated a refund of ₹1,299.00 for your order.</p></div>`,
  };
}

function mailbox() {
  const late = amazonId();
  const recent = amazonId();
  const old = amazonId();
  const tooOld = amazonId();
  const ago = (d: number) => new Date(Date.now() - d * DAY);
  return {
    late,
    recent,
    old,
    tooOld,
    messages: [
      amazonConfirmation("m-recent", recent, 10),
      // Newer than its confirmation: read oldest first, it updates the order
      // (newest first, it would wait in Review as an unknown order).
      amazonRefund("m-refund", recent, 5),
      amazonConfirmation("m-old", old, 150),
      {
        id: "m-noid",
        internalDate: ago(20).getTime(),
        date: ago(20).toUTCString(),
        from: "Flipkart <noreply@rmt.flipkart.com>",
        subject: "Refund initiated for your item",
        html: `<div><p>We have initiated a refund for your returned item.</p>
<img src="https://example.com/p.jpg" alt="Canvas Tote Bag Large">
<p>Canvas Tote Bag Large</p><p>Refund amount ₹499</p></div>`,
      },
      {
        id: "m-news",
        internalDate: ago(3).getTime(),
        date: ago(3).toUTCString(),
        from: "Amazon.in <deals@amazon.in>",
        subject: "Order more, save more: sale starts now – 50% off",
        text: "Shop our biggest sale. Unsubscribe from these emails anytime.",
      },
      // Outside "last 6 months": never found.
      amazonConfirmation("m-too-old", tooOld, 240),
      // Arrive while the import runs (after its checkpoint, before Gmail's
      // search sees them): the catch-up reads the order, not the chat.
      {
        ...amazonConfirmation("m-late", late, 0),
        historyId: 1001,
        afterCheckpoint: true,
        hiddenFromSearch: true,
      },
      {
        id: "m-late-personal",
        internalDate: Date.now(),
        date: new Date().toUTCString(),
        from: "A Friend <friend@mail.example>",
        subject: "Lunch on Sunday?",
        text: "Are you free?",
        historyId: 1002,
        afterCheckpoint: true,
        hiddenFromSearch: true,
      },
    ],
  };
}

async function seedMailbox(
  page: Page,
  sub: string,
  messages: unknown[],
  pageSize?: number,
) {
  const res = await page.request.post(`${MOCK_GOOGLE_URL}/__gmail/mailbox`, {
    data: { sub, messages, pageSize },
  });
  expect(res.ok()).toBe(true);
}

async function runImport(page: Page) {
  const card = page.getByTestId("gmail-import");
  await card.getByRole("radio", { name: /Last 6 months/ }).check();
  await card.getByRole("button", { name: "Continue" }).click();
  // Explicit confirmation, with the period spelled out.
  await expect(card.getByTestId("gmail-import-confirm")).toContainText(
    "Import order emails from",
  );
  await card.getByRole("button", { name: "Start import" }).click();
  await expect(card.getByTestId("gmail-import-summary")).toBeVisible({
    timeout: 90_000,
  });
}

const count = (page: Page, key: string) =>
  page.getByTestId(`import-${key}`).locator("dd");

test("import the last 6 months: oldest first, matched, Review, nothing twice", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const email = await signUp(page);
  const account = gmailAccount();
  const box = mailbox();
  await seedMailbox(page, account.sub, box.messages, 2); // 3 pages
  await nextConsent(page, { account });
  await connect(page);

  // Connected, but nothing imported until the user picks and confirms.
  const card = page.getByTestId("gmail-import");
  await expect(card.getByTestId("gmail-import-choose")).toBeVisible();
  await axe(page, "import: choose period");
  await card.getByRole("button", { name: "Continue" }).click();
  await expect(card.getByTestId("gmail-import-confirm")).toBeVisible();
  const sql = db();
  try {
    const before = await sql`
      select count(*)::int as n from email_sync_jobs j
      join users u on u.id = j.user_id where u.email = ${email}`;
    expect(before[0].n).toBe(0);
    await card.getByRole("button", { name: "Back" }).click();

    await runImport(page);
    await expect(card.getByTestId("gmail-import-status")).toHaveText(
      "Import finished.",
    );
    await expect(count(page, "scanned")).toHaveText("6");
    await expect(count(page, "created")).toHaveText("3");
    await expect(count(page, "updated")).toHaveText("1");
    await expect(count(page, "review")).toHaveText("1");
    await expect(count(page, "skipped")).toHaveText("1");
    await expect(count(page, "failed")).toHaveText("0");
    await expect(
      card.getByRole("link", { name: /waiting in Review/ }),
    ).toBeVisible();
    await axe(page, "import: summary");

    const orders = await sql`
      select p.external_order_id, p.delivery_date::text, p.delivery_date_estimated,
             p.order_date::text, p.shipping_status
      from purchases p join users u on u.id = p.user_id
      where u.email = ${email} order by p.order_date`;
    expect(orders.map((o) => o.external_order_id)).toEqual([
      box.old,
      box.recent,
      box.late,
    ]);
    // 150 days old, no delivery email: counted as delivered 5 days after
    // ordering, with a note in its history and no "Did it arrive?".
    const [old] = orders;
    expect(old.delivery_date_estimated).toBe(false);
    expect(
      (Date.parse(old.delivery_date) - Date.parse(old.order_date)) / DAY,
    ).toBe(5);
    const oldEvents = await sql`
      select e.kind, e.before from purchase_events e
      join purchases p on p.id = e.purchase_id
      where p.external_order_id = ${box.old} and e.kind = 'delivered'`;
    expect(oldEvents).toEqual([{ kind: "delivered", before: "assumed" }]);
    const checks = await sql`
      select count(*)::int as n from reminders r join purchases p on p.id = r.purchase_id
      where p.external_order_id = ${box.old} and r.kind = 'delivery_check' and r.sent_at is null`;
    expect(checks[0].n).toBe(0);
    // A 10-day-old order isn't assumed delivered.
    expect(
      orders[1].delivery_date_estimated === false && orders[1].delivery_date,
    ).toBeFalsy();

    // Imported rows: Gmail source, only pointers, nothing left unread.
    const rows = await sql`
      select ie.source, ie.status, ie.raw_encrypted is null as no_raw
      from inbound_emails ie join users u on u.id = ie.user_id
      where u.email = ${email}`;
    // 6 order-ish emails; the personal one was never recorded.
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.source === "gmail" && r.no_raw)).toBe(true);

    // Import again: every email is recognised, nothing is added twice.
    await card.getByRole("button", { name: "Import again" }).click();
    await runImport(page);
    await expect(count(page, "scanned")).toHaveText("5");
    await expect(count(page, "created")).toHaveText("0");
    await expect(count(page, "updated")).toHaveText("0");
    await expect(count(page, "skipped")).toHaveText("5");
    const after = await sql`
      select count(*)::int as n from purchases p join users u on u.id = p.user_id
      where u.email = ${email}`;
    expect(after[0].n).toBe(3);

    // The checkpoint for the optional sync later is the newest one.
    const [conn] = await sql`
      select c.last_history_id from email_connections c
      join users u on u.id = c.user_id
      where u.email = ${email} and c.disconnected_at is null`;
    expect(conn.last_history_id).toBe("1002");
  } finally {
    await sql.end();
  }

  // The Review email shows up where Review emails always do.
  await page.goto("/dashboard?tab=review");
  await expect(page.getByTestId("review-email")).toHaveCount(1);
});

test("an import can be cancelled; emails not read yet are released", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const email = await signUp(page);
  const account = gmailAccount();
  // Many emails, one per page, and Gmail "busy" at first (the client waits
  // ~7 s), so the import is surely still going when Cancel is clicked.
  await page.request.post(`${MOCK_GOOGLE_URL}/__gmail/mailbox`, {
    data: {
      sub: account.sub,
      messages: Array.from({ length: 150 }, (_, i) =>
        amazonConfirmation(`m-${i}`, amazonId(), 2 + i),
      ),
      pageSize: 1,
      throttle: 3,
    },
  });
  await nextConsent(page, { account });
  await connect(page);

  const card = page.getByTestId("gmail-import");
  await card.getByRole("button", { name: "Continue" }).click();
  await card.getByRole("button", { name: "Start import" }).click();
  await expect(card.getByTestId("gmail-import-progress")).toBeVisible();
  await card.getByRole("button", { name: "Cancel import" }).click();
  await expect(card.getByTestId("gmail-import-status")).toHaveText(
    "Import cancelled.",
    { timeout: 30_000 },
  );

  const sql = db();
  try {
    // Nothing waits half-read: unread emails are released for next time.
    const [left] = await sql`
      select count(*) filter (where ie.status = 'pending')::int as pending,
             count(*) filter (where ie.raw_encrypted is not null)::int as pointers
      from inbound_emails ie join users u on u.id = ie.user_id
      where u.email = ${email}`;
    expect(left).toEqual({ pending: 0, pointers: 0 });
    const [job] = await sql`
      select j.status from email_sync_jobs j join users u on u.id = j.user_id
      where u.email = ${email}`;
    expect(job.status).toBe("cancelled");
  } finally {
    await sql.end();
  }
});

test("the Gmail cron needs the cron secret", async ({ request }) => {
  expect((await request.get("/api/cron/gmail")).status()).toBe(401);
  const ok = await request.get("/api/cron/gmail", {
    headers: { authorization: `Bearer ${E2E_SECRETS.CRON_SECRET}` },
  });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ ok: true });
});

// ---------------------------------------------------------------------------
// Phase 3: hardening
// ---------------------------------------------------------------------------

const cronGmail = (page: Page) =>
  page.request.get("/api/cron/gmail", {
    headers: { authorization: `Bearer ${E2E_SECRETS.CRON_SECRET}` },
  });

test("a batch that died mid-import: the next one carries on, nothing lost or doubled (with Google throttling)", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const email = await signUp(page);
  const account = gmailAccount();
  const ids = Array.from({ length: 4 }, () => amazonId());
  // One per page; Gmail answers "too busy" to the first 3 calls.
  await page.request.post(`${MOCK_GOOGLE_URL}/__gmail/mailbox`, {
    data: {
      sub: account.sub,
      messages: ids.map((id, i) => amazonConfirmation(`m-${i}`, id, 3 + i)),
      pageSize: 1,
      throttle: 3,
    },
  });
  await nextConsent(page, { account });
  await connect(page);

  const sql = db();
  try {
    // The state a crashed batch leaves: listed up to page 2, one email
    // stuck "processing" for 11 minutes, the lease long expired. (Built
    // directly, since a real crash can't be timed in a browser test.)
    const [conn] = await sql`
      select c.id, c.user_id, c.provider_account_id from email_connections c
      join users u on u.id = c.user_id
      where u.email = ${email} and c.disconnected_at is null`;
    const [job] = await sql`
      insert into email_sync_jobs (connection_id, user_id, job_type, selected_period,
        date_from, date_to, status, total_candidates, next_page_token,
        initial_history_id, started_at, lease_until)
      values (${conn.id}, ${conn.user_id}, 'historical', '6_months',
        current_date - 180, current_date, 'running', 2, '2', '1000',
        now() - interval '20 minutes', now() - interval '5 minutes')
      returning id`;
    // Newest first in Gmail: pages 0 and 1 were m-0 and m-1.
    await sql`
      insert into inbound_emails (user_id, provider_message_id, source, sync_job_id,
        status, received_at, processed_at, attempts)
      values
        (${conn.user_id}, ${`gmail:${conn.user_id}:${conn.provider_account_id}:m-0`},
          'gmail', ${job.id}, 'processing', now() - interval '3 days',
          now() - interval '11 minutes', 1),
        (${conn.user_id}, ${`gmail:${conn.user_id}:${conn.provider_account_id}:m-1`},
          'gmail', ${job.id}, 'pending', now() - interval '4 days', null, 0)`;

    // Only the cron drives it (no page open): a few runs finish it.
    await expect
      .poll(
        async () => {
          await cronGmail(page);
          const [j] =
            await sql`select status from email_sync_jobs where id = ${job.id}`;
          return j.status;
        },
        { timeout: 180_000, intervals: [1000] },
      )
      .toBe("completed");

    const [done] = await sql`
      select total_candidates, imported_count, failed_count, skipped_count
      from email_sync_jobs where id = ${job.id}`;
    expect(done).toEqual({
      total_candidates: 4,
      imported_count: 4,
      failed_count: 0,
      skipped_count: 0,
    });
    const orders = await sql`
      select external_order_id from purchases p join users u on u.id = p.user_id
      where u.email = ${email} order by external_order_id`;
    expect(orders.map((o) => o.external_order_id)).toEqual([...ids].sort());
  } finally {
    await sql.end();
  }
});

test("Gmail access removed mid-import: the import stops cleanly and asks to reconnect", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signUp(page);
  const account = gmailAccount();
  await seedMailbox(
    page,
    account.sub,
    Array.from({ length: 60 }, (_, i) =>
      amazonConfirmation(`m-${i}`, amazonId(), 2 + i),
    ),
    1,
  );
  await nextConsent(page, { account });
  await connect(page);

  const card = page.getByTestId("gmail-import");
  await card.getByRole("button", { name: "Continue" }).click();
  await card.getByRole("button", { name: "Start import" }).click();
  await expect(card.getByTestId("gmail-import-progress")).toBeVisible();
  // At Google: Security → Third-party connections → remove KeepTrack.
  await page.request.post(`${MOCK_GOOGLE_URL}/__gmail/revoke-account`, {
    data: { sub: account.sub },
  });

  await expect(card.getByTestId("gmail-import-status")).toContainText(
    "Gmail access ended",
    { timeout: 90_000 },
  );
  await page.reload();
  await expect(page.getByTestId("gmail-status")).toContainText(
    "reconnect to keep importing",
  );
  await expect(
    page.getByRole("link", { name: "Reconnect Gmail" }),
  ).toBeVisible();
});

test("nothing from a Gmail import reaches the server logs", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signUp(page);
  const account = gmailAccount();
  const orderId = amazonId();
  const secretSubject = `Your order ${orderId} has been placed`;
  await seedMailbox(page, account.sub, [
    amazonConfirmation("m-log", orderId, 4),
  ]);
  await nextConsent(page, { account });
  await connect(page);
  await runImport(page);
  await expect(count(page, "created")).toHaveText("1");

  // next dev writes server (and browser console) output here.
  const log = await readFile(
    path.join(
      process.cwd(),
      ".next-e2e",
      "dev",
      "logs",
      "next-development.log",
    ),
    "utf8",
  ).catch(() => "");
  expect(log.length).toBeGreaterThan(0);
  for (const secret of [
    orderId,
    secretSubject,
    account.email,
    "Steel Water Bottle",
    "auto-confirm@amazon.in",
  ]) {
    expect(log, `log must not contain "${secret}"`).not.toContain(secret);
  }
  expect(log).not.toMatch(/\b(at|rt)-[0-9a-f]{24}\b/); // OAuth tokens
});

// ---------------------------------------------------------------------------
// Phase 4: optional ongoing sync
// ---------------------------------------------------------------------------

async function addGmail(page: Page, sub: string, message: unknown) {
  const res = await page.request.post(`${MOCK_GOOGLE_URL}/__gmail/add`, {
    data: { sub, message },
  });
  expect(res.ok()).toBe(true);
}

test("automatic checking: off by default; on reads new order emails once; off stops it; Check now works", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const email = await signUp(page);
  const account = gmailAccount();
  // Already in Gmail before sync is turned on: sync never back-fills.
  await seedMailbox(page, account.sub, [
    amazonConfirmation("m-before", amazonId(), 3),
  ]);
  await nextConsent(page, { account });
  await connect(page);

  const sql = db();
  const orders = async () =>
    (
      await sql`select p.external_order_id from purchases p join users u on u.id = p.user_id
                where u.email = ${email} order by p.created_at`
    ).map((r) => r.external_order_id);
  // This user's sync runs (the cron serves every user at once).
  const syncRuns = async () =>
    (
      await sql`select count(*)::int as n from email_sync_jobs j join users u on u.id = j.user_id
                where u.email = ${email} and j.job_type = 'incremental'`
    )[0].n as number;
  // Make the connection due again (the cron checks every 10 minutes).
  const makeDue = () => sql`
    update email_connections c set last_synced_at = now() - interval '11 minutes'
    from users u where u.id = c.user_id and u.email = ${email}`;
  try {
    const sw = page.getByTestId("gmail-sync-switch");
    await expect(sw).not.toBeChecked();
    await expect(page.getByTestId("gmail-sync-status")).toHaveText(
      "Not checked yet.",
    );
    await axe(page, "sync card");

    // Off: the cron never touches this mailbox.
    await cronGmail(page);
    expect(await syncRuns()).toBe(0);

    await sw.check();
    await expect(page.getByText("KeepTrack will check Gmail")).toBeVisible();
    // First check: starts from now (no back-fill).
    await cronGmail(page);
    expect(await syncRuns()).toBe(1);
    const [c1] = await sql`
      select c.sync_enabled, c.last_history_id, c.last_synced_at is not null as checked
      from email_connections c join users u on u.id = c.user_id
      where u.email = ${email} and c.disconnected_at is null`;
    expect(c1).toEqual({
      sync_enabled: true,
      last_history_id: "1000",
      checked: true,
    });
    expect(await orders()).toEqual([]);

    // A new order email arrives: the next check reads it, once.
    const newId = amazonId();
    await addGmail(page, account.sub, {
      ...amazonConfirmation("m-new", newId, 0),
      historyId: 1001,
    });
    await makeDue();
    await cronGmail(page);
    expect(await orders()).toEqual([newId]);
    await makeDue();
    await cronGmail(page);
    expect(await orders()).toEqual([newId]);
    await page.reload();
    await expect(page.getByTestId("gmail-sync-status")).toContainText(
      /Last checked .*: nothing new\./,
    );

    // Off: Gmail stays connected, new mail isn't read automatically.
    await page.getByTestId("gmail-sync-switch").uncheck();
    await expect(page.getByText("Automatic checking is off")).toBeVisible();
    const laterId = amazonId();
    await addGmail(page, account.sub, {
      ...amazonConfirmation("m-later", laterId, 0),
      historyId: 1002,
    });
    await makeDue();
    const runsBefore = await syncRuns();
    await cronGmail(page);
    expect(await syncRuns()).toBe(runsBefore);
    expect(await orders()).toEqual([newId]);
    await expect(page.getByTestId("gmail-status")).toHaveText("Connected");

    // "Check now" works with automatic checking off.
    await sql`update email_sync_jobs j set created_at = now() - interval '2 minutes'
              from users u where u.id = j.user_id and u.email = ${email}`;
    await page.getByRole("button", { name: "Check now" }).click();
    await expect(page.getByTestId("gmail-sync-status")).toContainText(
      "1 new order",
      { timeout: 60_000 },
    );
    expect(await orders()).toEqual([newId, laterId]);
  } finally {
    await sql.end();
  }
});

test("Gmail forgot the checkpoint: the check searches recent days instead and says so", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const email = await signUp(page);
  const account = gmailAccount();
  await seedMailbox(page, account.sub, []);
  await nextConsent(page, { account });
  await connect(page);
  await page.getByTestId("gmail-sync-switch").check();
  await expect(page.getByText("KeepTrack will check Gmail")).toBeVisible();

  const sql = db();
  try {
    // A checkpoint Gmail no longer keeps (the mock forgets ids below 500).
    await sql`
      update email_connections c set last_history_id = '100',
        last_synced_at = now() - interval '11 minutes'
      from users u where u.id = c.user_id and u.email = ${email}`;
    const orderId = amazonId();
    await addGmail(page, account.sub, {
      ...amazonConfirmation("m-recent", orderId, 0),
      historyId: 1001,
    });
    await cronGmail(page);
    const [c] = await sql`
      select c.last_sync_status, c.last_history_id from email_connections c
      join users u on u.id = c.user_id where u.email = ${email}`;
    // Recovered (reported, never silent), and a fresh checkpoint saved.
    expect(c).toEqual({
      last_sync_status: "recovered",
      last_history_id: "1001",
    });
    const rows = await sql`
      select p.external_order_id from purchases p join users u on u.id = p.user_id
      where u.email = ${email}`;
    expect(rows.map((r) => r.external_order_id)).toEqual([orderId]);
    // Leave it off so later tests' cron calls don't keep checking it.
    await sql`update email_connections c set sync_enabled = false
              from users u where u.id = c.user_id and u.email = ${email}`;
  } finally {
    await sql.end();
  }
  await page.reload();
  await expect(page.getByTestId("gmail-sync-status")).toContainText(
    "Gmail had lost track",
  );
});

test("disconnecting turns automatic checking off; reconnecting starts with it off", async ({
  page,
}) => {
  const email = await signUp(page);
  const account = gmailAccount();
  await nextConsent(page, { account });
  await connect(page);
  await page.getByTestId("gmail-sync-switch").check();
  await expect(page.getByText("KeepTrack will check Gmail")).toBeVisible();

  await page.getByRole("button", { name: "Disconnect Gmail" }).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByTestId("connect-gmail")).toBeVisible();
  await nextConsent(page, { account });
  await connect(page);
  await expect(page.getByTestId("gmail-sync-switch")).not.toBeChecked();

  const sql = db();
  try {
    const rows = await sql`
      select c.sync_enabled, c.disconnected_at is not null as gone
      from email_connections c join users u on u.id = c.user_id
      where u.email = ${email} order by c.created_at`;
    expect(rows).toEqual([
      { sync_enabled: false, gone: true },
      { sync_enabled: false, gone: false },
    ]);
  } finally {
    await sql.end();
  }
});
