import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

import { shadowRow, rulesOutcomeOf } from "@/lib/ingest/ai/shadow";
import type { EmailCategory, UnderstoodOrder } from "@/lib/ingest/ai/schema";
import type { UnderstandResult } from "@/lib/ingest/ai/understand-email";

// Phase 7E shadow records. Synthetic data only.

const provider = { name: "nvidia" as const, model: "test/model" };

function order(id: string | null, total: number | null): UnderstoodOrder {
  return {
    order: {
      email_type: "shipped",
      store_name: null,
      external_order_id: id,
      order_date: null,
      delivery_date: null,
      expected_delivery_date: null,
      currency: "INR",
      total_amount: total,
      items: [],
      return_window_days_stated: null,
      seller_name: null,
      confidence: 0.9,
    },
    outForDelivery: false,
    refundCompleted: false,
  };
}

function ok(
  category: EmailCategory,
  orders: UnderstoodOrder[] = [],
  confidence = 0.95,
): UnderstandResult {
  return {
    ok: true,
    provider: "nvidia",
    model: "test/model",
    ms: 1234.6,
    understanding: {
      category,
      isOrderRelated: true,
      confidence,
      merchantName: "Example Store",
      orders,
      missingFields: [],
      requiresReview: false,
    },
  };
}

describe("shadowRow", () => {
  it("records agreement without storing the order number or amount", () => {
    const row = shadowRow(
      "email-1",
      provider,
      ok("SHIPPING_UPDATE", [order("ex 1001", 1499.4)]),
      { type: "shipped", orderNumber: "EX-1001", total: 1499 },
    );
    expect(row).toEqual({
      inboundEmailId: "email-1",
      provider: "nvidia",
      model: "test/model",
      ms: 1235,
      errorCode: null,
      aiCategory: "SHIPPING_UPDATE",
      aiConfidence: 0.95,
      aiOutcome: "process",
      aiOrderCount: 1,
      aiFoundOrderNumber: true,
      rulesType: "shipped",
      rulesOutcome: "process",
      rulesFoundOrderNumber: true,
      orderNumberAgrees: true,
      totalAgrees: true,
    });
    expect(JSON.stringify(row)).not.toMatch(/1001|1499|Example Store/);
  });

  it("disagreements and missing values", () => {
    const row = shadowRow(
      "email-1",
      provider,
      ok("ORDER_CONFIRMATION", [order("EX-2", 500)]),
      { type: "order_confirmation", orderNumber: "EX-3", total: null },
    );
    expect(row).toMatchObject({ orderNumberAgrees: false, totalAgrees: null });
  });

  it("uses the same routing as live mode, order-number guard included", () => {
    const sureNo = ok("PROMOTIONAL", [], 1);
    expect(
      shadowRow("e", provider, sureNo, {
        type: "order_confirmation",
        orderNumber: null,
        total: null,
      }).aiOutcome,
    ).toBe("ignore");
    expect(
      shadowRow("e", provider, sureNo, {
        type: "order_confirmation",
        orderNumber: "EX-9",
        total: null,
      }).aiOutcome,
    ).toBe("process");
    expect(
      shadowRow("e", provider, ok("UNCERTAIN", [], 0.4), {
        type: "other",
        orderNumber: null,
        total: null,
      }),
    ).toMatchObject({ aiOutcome: "review", rulesOutcome: "ignore" });
  });

  it("an AI error is recorded as just the code", () => {
    const row = shadowRow(
      "email-1",
      provider,
      {
        ok: false,
        error: "llm_timeout",
        retryable: true,
        provider: "nvidia",
        ms: 20000,
      },
      { type: "shipped", orderNumber: null, total: null },
    );
    expect(row).toEqual({
      inboundEmailId: "email-1",
      provider: "nvidia",
      model: "test/model",
      ms: 20000,
      errorCode: "llm_timeout",
      rulesType: "shipped",
      rulesOutcome: "process",
      rulesFoundOrderNumber: false,
    });
  });

  it("rules outcome: 'other' is ignored, anything else processed", () => {
    expect(rulesOutcomeOf("other")).toBe("ignore");
    expect(rulesOutcomeOf("refund")).toBe("process");
  });
});
