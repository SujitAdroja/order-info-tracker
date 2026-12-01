import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { MOCK_GOOGLE_URL } from "../../playwright.config";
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
  await page.goto("/settings");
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
             position('rt-' in convert_from(c.encrypted_refresh_token, 'latin1')) as plain_rt,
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
    await page.goto("/settings");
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

  await page.goto("/settings");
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
