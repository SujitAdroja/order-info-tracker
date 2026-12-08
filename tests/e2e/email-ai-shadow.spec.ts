import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import postgres from "postgres";
import { E2E_SECRETS, SHADOW_URL } from "../../playwright.config";
import { orderConfirmation } from "./inbound-fixtures";
import { signUp } from "./helpers";

// Phase 7E shadow mode: a second app server (EMAIL_AI_SHADOW=true) with the
// same mock NVIDIA API. The AI's answer is only recorded in email_ai_shadow;
// every outcome is the rules'. SYNTHETIC emails only.
test.skip(({ isMobile }) => isMobile, "pipeline tests run once (desktop)");
test.use({ timezoneId: "Asia/Kolkata", baseURL: SHADOW_URL });

// The shadow server compiles pages on first use; do that once, up front,
// so a cold start can't time out a test's sign-in.
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  for (const path of ["/login", "/settings?tab=email", "/dashboard"])
    await request.get(path, { timeout: 240_000 });
});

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
  status: string;
  error_code: string | null;
  shipping_status: string | null;
  shadow: Record<string, unknown> | null;
};

async function emailsOf(to: string): Promise<Row[]> {
  const sql = postgres(
    process.env.DATABASE_URL ??
      "postgres://keeptrack:keeptrack@localhost:5434/keeptrack",
    { max: 1 },
  );
  try {
    return await sql<Row[]>`
      select e.status, e.error_code, p.shipping_status,
             to_jsonb(s) - 'id' - 'inbound_email_id' - 'created_at' as shadow
      from inbound_emails e
      join forwarding_addresses f on f.user_id = e.user_id
      left join purchases p on p.id = e.purchase_id
      left join email_ai_shadow s on s.inbound_email_id = e.id
      where f.local_part = ${to.split("@")[0]}
      order by e.received_at`;
  } finally {
    await sql.end();
  }
}

async function settled(to: string, count: number) {
  let rows: Row[] = [];
  await expect(async () => {
    rows = await emailsOf(to);
    expect(
      rows.filter((r) =>
        ["parsed", "ignored", "needs_review", "failed"].includes(r.status),
      ),
    ).toHaveLength(count);
  }).toPass({ timeout: 30_000, intervals: [500, 1000, 2000] });
  return rows;
}

test("shadow: the AI's 'promotion' is recorded, but the rules decide", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  await post(
    request,
    storeEmail(
      to,
      "[ai:promo] Your order of savings is here: 50% off today",
      "Your order of savings is here. Shop now.",
    ),
  );
  const [row] = await settled(to, 1);
  // Live mode would ignore it (email-ai.spec.ts); here the rules' "order" stands.
  expect(row.error_code).not.toBe("not_a_purchase");
  expect(row.status).not.toBe("ignored");
  expect(row.shadow).toMatchObject({
    provider: "nvidia",
    model: "e2e/mock-model",
    error_code: null,
    ai_category: "PROMOTIONAL",
    ai_outcome: "ignore",
    rules_type: "order_confirmation",
    rules_outcome: "process",
    rules_found_order_number: false,
  });
  // Nothing from the email itself is stored.
  expect(JSON.stringify(row.shadow)).not.toMatch(/savings|Shop now|amazon/i);
});

test("shadow: the AI's out-for-delivery reading doesn't move the order; order numbers are compared", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  const orderId = `403-${Date.now()}-7`;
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
  expect(rows[1].shipping_status).not.toBe("out_for_delivery");
  expect(rows[1].shadow).toMatchObject({
    ai_category: "SHIPPING_UPDATE",
    ai_outcome: "process",
    ai_found_order_number: true,
    rules_found_order_number: true,
    order_number_agrees: true,
    total_agrees: null,
  });
});

test("shadow: an AI outage is recorded and never fails or delays the email", async ({
  page,
  request,
}) => {
  await signUp(page);
  const to = await forwardingAddress(page);
  await post(
    request,
    storeEmail(to, "[ai:busy] Your order has shipped", "Order shipped."),
  );
  const [row] = await settled(to, 1);
  // Live mode would mark it failed and retry later (email-ai.spec.ts).
  expect(row.status).not.toBe("failed");
  expect(row.shadow).toMatchObject({
    error_code: "llm_unavailable",
    ai_category: null,
    ai_outcome: null,
    rules_type: "shipped",
    rules_outcome: "process",
  });
});

test("shadow: an unclear email the rules ignore is recorded as 'AI would send to Review'", async ({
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
    status: "ignored",
    error_code: "not_a_purchase",
  });
  expect(row.shadow).toMatchObject({
    ai_category: "UNCERTAIN",
    ai_outcome: "review",
    rules_outcome: "ignore",
  });
});
