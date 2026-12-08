import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import postgres from "postgres";
import { E2E_SECRETS, MOCK_NVIDIA_URL } from "../../playwright.config";
import { orderConfirmation } from "./inbound-fixtures";
import { signUp } from "./helpers";

// Phase 7: AI email understanding, end to end through the real pipeline with
// a local mock NVIDIA API (tests/e2e/mocks/nvidia-api.mjs). The mock answers
// only subjects marked "[ai:…]". SYNTHETIC emails only.
test.skip(({ isMobile }) => isMobile, "pipeline tests run once (desktop)");
test.use({ timezoneId: "Asia/Kolkata" });

const AUTH = `Basic ${Buffer.from(
  `${E2E_SECRETS.INBOUND_WEBHOOK_USER}:${E2E_SECRETS.INBOUND_WEBHOOK_PASSWORD}`,
).toString("base64")}`;

async function post(request: APIRequestContext, payload: unknown) {
  const res = await request.post("/api/inbound/email", {
    data: payload,
    headers: { authorization: AUTH },
  });
  expect(res.status()).toBe(200);
}

async function forwardingAddress(page: Page) {
  await page.goto("/settings?tab=email");
  return (await page.getByTestId("forwarding-address").textContent())!.trim();
}

/** An auto-forwarded store email (Gmail filter), synthetic. */
function storeEmail(to: string, subject: string, text: string) {
  return {
    MessageID: randomUUID(),
    From: "auto-confirm@amazon.in",
    FromFull: { Email: "auto-confirm@amazon.in", Name: "Amazon.in" },
    To: to,
    ToFull: [{ Email: to, Name: "" }],
    OriginalRecipient: to,
    Date: "Fri, 06 Mar 2026 09:00:00 +0530",
    Headers: [{ Name: "X-Forwarded-For", Value: `me@gmail.example ${to}` }],
    Attachments: [],
    Subject: subject,
    TextBody: text,
    HtmlBody: null,
  };
}

type Row = {
  email_type: string | null;
  status: string;
  error_code: string | null;
  review_reason: string | null;
  purchase_id: string | null;
  shipping_status: string | null;
};

/** This user's processed emails (oldest first), with the linked order's stage. */
async function emailsOf(to: string): Promise<Row[]> {
  const sql = postgres(
    process.env.DATABASE_URL ??
      "postgres://keeptrack:keeptrack@localhost:5434/keeptrack",
    { max: 1 },
  );
  try {
    return await sql<Row[]>`
      select e.email_type, e.status, e.error_code,
             e.review_reason, e.purchase_id, p.shipping_status
      from inbound_emails e
      join forwarding_addresses f on f.user_id = e.user_id
      left join purchases p on p.id = e.purchase_id
      where f.local_part = ${to.split("@")[0]}
      order by e.received_at`;
  } finally {
    await sql.end();
  }
}

/** Waits until `count` emails are done (not pending/processing). */
async function settled(
  to: string,
  count: number,
  done = ["parsed", "ignored", "needs_review"],
) {
  let rows: Row[] = [];
  await expect(async () => {
    rows = await emailsOf(to);
    expect(rows.filter((r) => done.includes(r.status))).toHaveLength(count);
  }).toPass({ timeout: 30_000, intervals: [500, 1000, 2000] });
  return rows;
}

test("a promotion that sounds like an order is ignored when the AI is sure", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  // The rules alone would read "your order" as an order confirmation.
  await post(
    request,
    storeEmail(
      to,
      "[ai:promo] Your order of savings is here: 50% off today",
      "Your order of savings is here. Shop now.",
    ),
  );
  const [row] = await settled(to, 1);
  expect(row).toMatchObject({
    status: "ignored",
    error_code: "not_a_purchase",
    purchase_id: null,
  });
});

test("payment confirmations update a known order and never create one", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);

  // Unknown order: ignored (owner's decision, 8 Dec 2026), not Review.
  await post(
    request,
    storeEmail(
      to,
      `[ai:payment PAY-${Date.now()}] Payment received`,
      "Thanks for your payment.",
    ),
  );
  const [unmatched] = await settled(to, 1);
  expect(unmatched).toMatchObject({
    status: "ignored",
    error_code: "payment_unmatched",
    review_reason: null,
    purchase_id: null,
  });

  // Known order: the payment is attached to it.
  const orderId = `403-${Date.now()}-5`;
  await post(request, orderConfirmation(to, orderId));
  const rows = await settled(to, 2);
  const created = rows[1].purchase_id;
  expect(created).toBeTruthy();
  await post(
    request,
    storeEmail(
      to,
      `[ai:payment ${orderId}] Payment received`,
      "Thanks for your payment.",
    ),
  );
  const after = await settled(to, 3);
  expect(after[2]).toMatchObject({ status: "parsed", purchase_id: created });
});

test("the AI's out-for-delivery reading moves the order on, even when the wording doesn't say so", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  const orderId = `403-${Date.now()}-6`;
  await post(request, orderConfirmation(to, orderId));
  await settled(to, 1);
  await post(
    request,
    storeEmail(
      to,
      `[ai:ship ${orderId}] An update on your parcel`,
      `Order ${orderId}: your parcel is with our delivery partner nearby.`,
    ),
  );
  const rows = await settled(to, 2);
  expect(rows[1]).toMatchObject({
    status: "parsed",
    purchase_id: rows[0].purchase_id,
    shipping_status: "out_for_delivery",
  });
});

test("an email the AI can't make sense of goes to Review, never to an order", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  await post(
    request,
    storeEmail(
      to,
      "[ai:uncertain] About your recent activity",
      "Please see the details in the app.",
    ),
  );
  const [row] = await settled(to, 1);
  expect(row).toMatchObject({
    status: "needs_review",
    review_reason: "insufficient_order_identity",
    error_code: "ai_uncertain",
    purchase_id: null,
  });
  await page.goto("/dashboard?tab=review");
  await expect(page.getByTestId("review-email")).toHaveCount(1);
});

test("a busy AI provider means try later, not a lost email; requests are authenticated and schema-bound", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  await post(
    request,
    storeEmail(to, "[ai:busy] Your order has shipped", "Order shipped."),
  );
  const [row] = await settled(to, 1, ["failed"]);
  expect(row).toMatchObject({
    error_code: "llm_unavailable",
    purchase_id: null,
  });

  const calls = (await (
    await request.get(`${MOCK_NVIDIA_URL}/__calls`)
  ).json()) as {
    auth: boolean;
    model: string;
    format: string;
    subject: string;
  }[];
  const mine = calls.filter((c) => c.subject.startsWith("[ai:busy]"));
  expect(mine.length).toBeGreaterThan(0);
  for (const c of mine)
    expect(c).toMatchObject({
      auth: true,
      model: "e2e/mock-model",
      format: "json_schema",
    });
});
