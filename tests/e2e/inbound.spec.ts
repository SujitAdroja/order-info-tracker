import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import postgres from "postgres";
import { E2E_SECRETS } from "../../playwright.config";
import {
  cancellation,
  flipkartRefundNoId,
  deliveredNotice,
  gmailVerification,
  gmailVerificationLink,
  newsletter,
  orderConfirmation,
  smallStoreReturn,
} from "./inbound-fixtures";
import { signUp } from "./helpers";

// One mobile pass is enough for a server pipeline; UI is covered elsewhere.
test.skip(({ isMobile }) => isMobile, "pipeline tests run once (desktop)");
test.use({ timezoneId: "Asia/Kolkata" });

const AUTH = `Basic ${Buffer.from(
  `${E2E_SECRETS.INBOUND_WEBHOOK_USER}:${E2E_SECRETS.INBOUND_WEBHOOK_PASSWORD}`,
).toString("base64")}`;

async function post(request: APIRequestContext, payload: unknown, auth = AUTH) {
  return request.post("/api/inbound/email", {
    data: payload,
    headers: { authorization: auth },
  });
}

async function forwardingAddress(page: Page) {
  await page.goto("/settings");
  return (await page.getByTestId("forwarding-address").textContent())!.trim();
}

/** Reloads a page until `check` passes (processing runs after the response). */
async function eventually(page: Page, url: string, check: () => Promise<void>) {
  await expect(async () => {
    await page.goto(url);
    await check();
  }).toPass({ timeout: 30_000, intervals: [500, 1000, 2000] });
}

function db() {
  return postgres(
    process.env.DATABASE_URL ??
      "postgres://keeptrack:keeptrack@localhost:5434/keeptrack",
    {
      max: 1,
    },
  );
}

test.describe("webhook security", () => {
  test("rejects missing or wrong credentials", async ({ request }) => {
    expect((await post(request, {}, "")).status()).toBe(401);
    const wrong = `Basic ${Buffer.from("e2e-postmark:nope").toString("base64")}`;
    expect((await post(request, {}, wrong)).status()).toBe(401);
  });

  test("rejects malformed payloads and accepts unknown recipients silently", async ({
    request,
  }) => {
    expect((await post(request, { nope: true })).status()).toBe(400);
    const res = await post(request, newsletter("u-zzzzzzzz@in.keeptrack.app"));
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ignored" });
  });

  test("cron endpoints require the secret", async ({ request }) => {
    expect((await request.get("/api/cron/retry")).status()).toBe(401);
    const ok = await request.get("/api/cron/retry", {
      headers: { authorization: `Bearer ${E2E_SECRETS.CRON_SECRET}` },
    });
    expect(ok.status()).toBe(200);
  });
});

test("forwarded order → review draft → delivered merges → cancelled; raw deleted", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  const orderId = `403-${Date.now()}-1`;

  // 1. Order confirmation (manual Gmail forward). No LLM in tests → plan B draft.
  const first = orderConfirmation(to, orderId);
  const res = await post(request, first);
  expect(await res.json()).toMatchObject({ ok: true, status: "accepted" });

  // EC-ING-01: provider retry with the same MessageID is a no-op.
  expect(await (await post(request, first)).json()).toMatchObject({
    status: "duplicate",
  });

  await eventually(page, "/dashboard", async () => {
    await expect(
      page.getByTestId("purchase-card").filter({ hasText: "Amazon.in" }),
    ).toBeVisible();
  });
  await page
    .getByTestId("purchase-card")
    .filter({ hasText: "Amazon.in" })
    .click();

  // Review screen explains why, and the generic extractor pre-filled details.
  const callout = page.getByTestId("review-callout");
  await expect(callout).toContainText("Please confirm these details");
  await expect(callout).toContainText("We couldn't find the item names.");
  // Automatic reading being off isn't a gap in the order: not flagged.
  await expect(callout).not.toContainText("Automatic reading");
  await expect(page.getByRole("article").getByText(orderId)).toBeVisible();
  await expect(page.getByRole("article").getByText(/₹1,299/)).toBeVisible();
  await expect(page.getByTestId("email-provenance")).toContainText(
    "original deleted",
  );
  const purchaseUrl = page.url();

  // 2. Delivered (auto-forwarded) → same purchase, delivery date set (EC-ING-03).
  await post(request, deliveredNotice(to, orderId));
  await eventually(page, purchaseUrl, async () => {
    await expect(
      page.locator("dl").getByText("Delivered", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("5 Mar 2026", { exact: true })).toBeVisible();
  });
  await expect(page.getByTestId("email-provenance").locator("li")).toHaveCount(
    2,
  );

  // Auto-forward header marks Gmail forwarding as verified (F2 step 4).
  await page.goto("/onboarding?tab=auto-forward");
  await expect(page.getByText("Gmail forwarding is working")).toBeVisible();

  // History: what the emails did, marked as coming from an email.
  await page.goto(purchaseUrl);
  const history = page.getByTestId("history-event");
  await expect(history.first()).toContainText("Delivered");
  await expect(history.first()).toContainText("from an email");
  await expect(history.last()).toContainText("Order added from an email");

  // 3. Cancellation → purchase cancelled.
  await post(request, cancellation(to, orderId));
  await eventually(page, purchaseUrl, async () => {
    await expect(page.getByTestId("status-badge")).toHaveText("Cancelled");
  });

  // Only one purchase exists for this order (EC-ING-02/03); being cancelled,
  // its refund is tracked under Returns & refunds.
  await page.goto("/dashboard?tab=returns");
  await expect(
    page.getByTestId("purchase-card").filter({ hasText: "Amazon.in" }),
  ).toHaveCount(1);

  // Privacy: no raw content left, and no subject stored in clear (EC-ACC-07).
  const sql = db();
  try {
    const rows = await sql`
      select raw_encrypted is null as raw_gone, subject_hash, status
      from inbound_emails e
      join forwarding_addresses f on f.user_id = e.user_id
      where f.local_part = ${to.split("@")[0]}`;
    expect(rows.length).toBe(3);
    for (const r of rows) {
      expect(r.raw_gone).toBe(true);
      expect(r.subject_hash).toMatch(/^[0-9a-f]{64}$/);
      // A known order's emails never land in Review.
      expect(r.status).toBe("parsed");
    }
  } finally {
    await sql.end();
  }
});

test("Gmail verification code shows in onboarding and creates no purchase", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);

  await page.goto("/onboarding?tab=auto-forward");
  await expect(
    page.getByText("Waiting for Gmail's confirmation email"),
  ).toBeVisible();

  await post(request, gmailVerification(to, "123456789"));
  // Live polling: the code appears without reloading.
  await expect(page.getByTestId("gmail-code")).toHaveText("123456789", {
    timeout: 45_000, // first hit compiles the polling route on a cold dev server
  });

  // Newer Gmail emails carry only a link: it replaces the code as a button.
  await post(request, gmailVerificationLink(to, "fakeToken123"));
  await expect(page.getByTestId("gmail-confirm-link")).toHaveAttribute(
    "href",
    "https://mail.google.com/mail/vf-%5BfakeToken123%5D-x",
    { timeout: 15_000 },
  );

  await post(request, newsletter(to)); // EC-ING-10: not a purchase
  await page.waitForTimeout(1500);
  await page.goto("/dashboard");
  await expect(page.getByText("Nothing tracked yet")).toBeVisible();
});

test("'Looks right' clears email review flags", async ({ page, request }) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  await post(request, orderConfirmation(to, `171-${Date.now()}-9`));

  await eventually(page, "/dashboard", async () => {
    await expect(page.getByTestId("purchase-card")).toHaveCount(1);
  });
  await page.getByTestId("purchase-card").click();
  await page.getByRole("button", { name: "Looks right" }).click();

  // An unknown window is a 7-day estimate, not a question: nothing left to review.
  await expect(page.getByTestId("review-callout")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Looks right" })).toHaveCount(
    0,
  );
});

/** This user's emails, as stored (for privacy and Review checks). */
async function emailsOf(to: string) {
  const sql = db();
  try {
    return await sql`
      select e.status, e.review_reason, e.raw_encrypted is null as raw_gone,
             e.review_data is not null as has_data, e.purchase_id
      from inbound_emails e
      join forwarding_addresses f on f.user_id = e.user_id
      where f.local_part = ${to.split("@")[0]}`;
  } finally {
    await sql.end();
  }
}

/** Forwards a cancellation for an order we don't have; waits for Review. */
async function unmatchedCancellation(page: Page, request: APIRequestContext) {
  const to = await forwardingAddress(page);
  const orderId = `403-${Date.now()}-7`;
  await post(request, cancellation(to, orderId));
  await eventually(page, "/dashboard?tab=review", async () => {
    await expect(page.getByTestId("review-email")).toHaveCount(1);
  });
  return { to, orderId, card: page.getByTestId("review-email") };
}

test("a small store's return emails find the order and move it one step at a time", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  const sql = db();
  try {
    const [{ user_id }] = await sql`
      select user_id from forwarding_addresses
      where local_part = ${to.split("@")[0]}`;
    // The order is under the store's proper name; another store happens to
    // use the same order number.
    const add = async (store: string) => {
      const [{ id }] = await sql`
        insert into purchases (user_id, store_name, external_order_id, source, order_date, delivery_date)
        values (${user_id}, ${store}, 'U123456', 'manual', '2026-02-25', '2026-03-01')
        returning id`;
      await sql`insert into purchase_items (purchase_id, name) values (${id}, 'Jeans')`;
      return id as string;
    };
    const mine = await add("Acme Fashion");
    const other = await add("Other Shop");
    const item = async (id: string) => {
      const [row] = await sql`
        select return_stage, pickup_on::text as pickup_on, refund_received_on
        from purchase_items where purchase_id = ${id}`;
      return { ...row };
    };

    for (const [email, stage, pickup] of [
      ["requested", "requested", null],
      ["out_for_pickup", "pickup_scheduled", "2026-03-04"],
    ] as const) {
      await post(request, smallStoreReturn(to, "U123456", email));
      await expect
        .poll(() => item(mine), { timeout: 30_000 })
        .toEqual({
          return_stage: stage,
          pickup_on: pickup,
          refund_received_on: null,
        });
    }
    // A real refund email still starts the refund.
    await post(request, smallStoreReturn(to, "U123456", "refund_started"));
    await expect
      .poll(async () => (await item(mine)).return_stage, { timeout: 30_000 })
      .toBe("refund_started");

    expect((await item(other)).return_stage).toBeNull();
    const [{ n }] = await sql`
      select count(*)::int as n from purchases where user_id = ${user_id}`;
    expect(n).toBe(2);
  } finally {
    await sql.end();
  }
});

test.describe("Review", () => {
  test("an unmatched cancellation waits in Review, then goes to the order you pick", async ({
    page,
    request,
  }) => {
    await signUp(page);
    // An Amazon order added by hand, without its order number.
    await page.goto("/add");
    await page.getByLabel("Store").fill("Amazon.in");
    await page.getByLabel("Order date").fill("2026-03-02");
    await page.getByLabel("Item name").fill("Kettle");
    await page.getByLabel("Price").fill("1299");
    await page.getByRole("button", { name: "Save purchase" }).click();
    await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
    const purchaseUrl = page.url();

    const { to, orderId, card } = await unmatchedCancellation(page, request);
    await expect(card.getByTestId("review-reason")).toHaveText(
      "It's about an order we don't have yet.",
    );
    await expect(card).toContainText(`Order ${orderId}`);
    // Other tabs point here.
    await page.goto("/dashboard?tab=history");
    await expect(page.getByTestId("review-banner")).toBeVisible();

    // Raw email gone, what we read kept (encrypted); no purchase made on a guess.
    expect(await emailsOf(to)).toEqual([
      {
        status: "needs_review",
        review_reason: "unmatched_order",
        raw_gone: true,
        has_data: true,
        purchase_id: null,
      },
    ]);

    // "It's about" the Kettle order (same store, suggested).
    await page.goto("/dashboard?tab=review");
    await expect(card.getByLabel("It's about")).toContainText("Kettle");
    await card.getByRole("button", { name: "Add to this order" }).click();
    await expect(page.getByTestId("review-email")).toHaveCount(0);

    await page.goto(purchaseUrl);
    await expect(page.getByTestId("item-row")).toContainText("Cancelled");
    const [row] = await emailsOf(to);
    expect(row).toMatchObject({
      status: "parsed",
      review_reason: null,
      has_data: false,
      purchase_id: purchaseUrl.split("/").pop(),
    });
  });

  test("an email that fits two orders waits for you to pick one", async ({
    page,
    request,
  }) => {
    await signUp(page);
    // The same slides ordered twice from Flipkart, both delivered.
    const orders: string[] = [];
    for (const [ordered, delivered] of [
      ["2026-02-01", "2026-02-04"],
      ["2026-02-15", "2026-02-18"],
    ]) {
      await page.goto("/add");
      await page.getByLabel("Store").fill("Flipkart");
      await page.getByLabel("Order date").fill(ordered);
      await page.getByLabel("Delivery date").fill(delivered);
      await page
        .getByLabel("Item name")
        .fill("PUMA Men Royalcat Comfort Slides");
      await page.getByLabel("Price").fill("1332");
      await page.getByRole("button", { name: "Save purchase" }).click();
      await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
      orders.push(page.url());
    }
    const [first, second] = orders;
    const idOf = (url: string) => url.split("/").pop()!;

    // A refund naming the item, without an order number: it fits both.
    const to = await forwardingAddress(page);
    await post(request, flipkartRefundNoId(to));
    await eventually(page, "/dashboard?tab=review", async () => {
      await expect(page.getByTestId("review-email")).toHaveCount(1);
    });
    const card = page.getByTestId("review-email");
    await expect(card.getByTestId("review-reason")).toHaveText(
      "It could belong to more than one of your orders.",
    );
    await expect(card).toContainText("Refund from Flipkart");
    // The choice is exactly the two orders it fits.
    const choice = card.getByLabel("It's about");
    await expect(choice.locator("option")).toHaveCount(2);
    await expect(choice.locator(`option[value="${idOf(first)}"]`)).toHaveCount(
      1,
    );
    await expect(choice.locator(`option[value="${idOf(second)}"]`)).toHaveCount(
      1,
    );

    // Nothing was applied on a guess.
    for (const url of orders) {
      await page.goto(url);
      await expect(page.getByTestId("refund-status")).toHaveCount(0);
    }
    expect(await emailsOf(to)).toEqual([
      expect.objectContaining({
        status: "needs_review",
        review_reason: "ambiguous_order_match",
        has_data: true,
        purchase_id: null,
      }),
    ]);

    // It's the second order: only that one gets the refund.
    await page.goto("/dashboard?tab=review");
    await choice.selectOption(idOf(second));
    await card.getByRole("button", { name: "Add to this order" }).click();
    await expect(page.getByTestId("review-email")).toHaveCount(0);

    await page.goto(second);
    await expect(page.getByTestId("refund-status")).toContainText("₹1,332");
    const history = page.getByTestId("history-event");
    await expect(
      history.filter({ hasText: "An email from Review was added" }),
    ).toContainText("by you");
    await expect(history.filter({ hasText: "Refund started" })).toContainText(
      "from an email",
    );
    await page.goto(first);
    await expect(page.getByTestId("refund-status")).toHaveCount(0);
    expect(await emailsOf(to)).toEqual([
      expect.objectContaining({
        status: "parsed",
        has_data: false,
        purchase_id: idOf(second),
      }),
    ]);
  });

  test("add an email from Review as a new order, details prefilled", async ({
    page,
    request,
  }) => {
    await signUp(page);
    const { card, orderId } = await unmatchedCancellation(page, request);
    await card.getByRole("link", { name: "Add as new order" }).click();
    await expect(page).toHaveURL(/\/review\/[0-9a-f-]{36}$/);
    await expect(page.getByLabel("Store")).toHaveValue("Amazon.in");
    await expect(page.getByLabel("Order number")).toHaveValue(orderId);
    await page.getByLabel("Item name").fill("Kettle");
    await page.getByRole("button", { name: "Save as new order" }).click();
    await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Kettle");

    await page.goto("/dashboard?tab=review");
    await expect(page.getByTestId("review-email")).toHaveCount(0);
  });

  test("ignore an email: it leaves Review and what we read is deleted", async ({
    page,
    request,
  }) => {
    await signUp(page);
    const { to, card } = await unmatchedCancellation(page, request);
    await card.getByRole("button", { name: "Ignore" }).click();
    await expect(page.getByTestId("review-email")).toHaveCount(0);
    // Nothing else tracked: back to the empty dashboard.
    await expect(page.getByText("Nothing tracked yet")).toBeVisible();
    expect(await emailsOf(to)).toEqual([
      expect.objectContaining({ status: "ignored", has_data: false }),
    ]);
  });
});
