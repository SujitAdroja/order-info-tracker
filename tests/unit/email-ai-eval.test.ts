import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  evalCaseSchema,
  evalFileSchema,
  formatReport,
  scoreCase,
  summarize,
  type EvalCase,
} from "@/lib/ingest/ai/eval";
import type { EmailCategory, UnderstoodOrder } from "@/lib/ingest/ai/schema";
import type { UnderstandResult } from "@/lib/ingest/ai/understand-email";

// Phase 7D scoring. Synthetic data only.

function evalCase(
  over: Partial<Omit<EvalCase, "expect">> & {
    expect?: Record<string, unknown>;
  } = {},
): EvalCase {
  return evalCaseSchema.parse({
    id: "case-1",
    from: "orders@example-store.test",
    subject: "Your order EX-1 has shipped",
    date: "2026-11-01T10:00:00+05:30",
    text: "Order EX-1 has shipped. Total ₹1,499.",
    ...over,
    expect: {
      category: "SHIPPING_UPDATE",
      outcome: "process",
      orders: [{ order_number: "EX-1", total_amount: 1499 }],
      ...over.expect,
    },
  });
}

function order(id: string | null, over: Partial<UnderstoodOrder> = {}) {
  return {
    order: {
      email_type: "shipped",
      store_name: null,
      external_order_id: id,
      order_date: null,
      delivery_date: null,
      expected_delivery_date: null,
      currency: "INR",
      total_amount: 1499,
      items: [],
      return_window_days_stated: null,
      seller_name: null,
      confidence: 0.9,
    },
    outForDelivery: false,
    refundCompleted: false,
    ...over,
  } as UnderstoodOrder;
}

function ok(
  category: EmailCategory,
  orders: UnderstoodOrder[] = [],
  confidence = 0.95,
  ms = 100,
): UnderstandResult {
  return {
    ok: true,
    provider: "nvidia",
    model: "test",
    ms,
    understanding: {
      category,
      isOrderRelated: !["PROMOTIONAL", "UNRELATED"].includes(category),
      confidence,
      merchantName: null,
      orders,
      missingFields: [],
      requiresReview: false,
    },
  };
}

describe("eval case schema", () => {
  it("accepts one category or several, and normalises to a list", () => {
    const c = evalCase({
      expect: { category: ["REFUND_UPDATE", "CANCELLATION_UPDATE"] },
    });
    expect(c.expect.category).toEqual(["REFUND_UPDATE", "CANCELLATION_UPDATE"]);
    expect(c.expect.outcome).toEqual(["process"]);
  });

  it("rejects an unknown category or outcome", () => {
    expect(() => evalCase({ expect: { category: "SPAM" } })).toThrow();
    expect(() => evalCase({ expect: { outcome: "delete" } })).toThrow();
  });

  it("every committed synthetic case is valid, unique and supported by its text", () => {
    const dir = path.resolve(__dirname, "../fixtures/ai-eval");
    const cases = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) =>
        evalFileSchema.parse(
          JSON.parse(readFileSync(path.join(dir, f), "utf8")),
        ),
      );
    expect(cases.length).toBeGreaterThanOrEqual(40);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    const norm = (s: string) => s.replace(/[\s#-]/g, "").toUpperCase();
    for (const c of cases)
      for (const o of c.expect.orders ?? [])
        if (o.order_number)
          expect(norm(c.text), c.id).toContain(norm(o.order_number));
  });
});

describe("scoreCase", () => {
  it("scores a correct reading", () => {
    const s = scoreCase(evalCase(), ok("SHIPPING_UPDATE", [order("EX-1")]));
    expect(s).toMatchObject({
      ok: true,
      categoryOk: true,
      outcome: "process",
      outcomeOk: true,
      falseIgnore: false,
      invented: [],
    });
    expect(s.fields).toEqual({ order_number: [1, 1], total_amount: [1, 1] });
  });

  it("matches order numbers ignoring spaces, # and dashes", () => {
    const s = scoreCase(evalCase(), ok("SHIPPING_UPDATE", [order("#ex 1")]));
    expect(s.fields.order_number).toEqual([1, 1]);
  });

  it("flags an order email the AI would have the app ignore", () => {
    // The rules see "shipped"; a sure PROMOTIONAL overrides them.
    const s = scoreCase(evalCase(), ok("PROMOTIONAL", [], 0.95));
    expect(s).toMatchObject({ outcome: "ignore", falseIgnore: true });
  });

  it("a not-sure PROMOTIONAL doesn't override the rules", () => {
    const s = scoreCase(evalCase(), ok("PROMOTIONAL", [], 0.6));
    expect(s).toMatchObject({ outcome: "process", falseIgnore: false });
  });

  it("an unclear email with nothing for the rules goes to review", () => {
    const c = evalCase({
      subject: "About your recent activity",
      text: "Open the app.",
      expect: { category: "UNCERTAIN", outcome: "review", orders: undefined },
    });
    const s = scoreCase(c, ok("UNCERTAIN", [], 0.4));
    expect(s).toMatchObject({ outcome: "review", outcomeOk: true });
  });

  it("records order numbers that aren't in the email", () => {
    const s = scoreCase(
      evalCase(),
      ok("SHIPPING_UPDATE", [order("EX-1"), order("ZZ-999")]),
    );
    expect(s.invented).toEqual(["ZZ-999"]);
  });

  it("scores out-for-delivery and refund flags", () => {
    const c = evalCase({
      expect: {
        orders: [
          {
            order_number: "EX-1",
            out_for_delivery: true,
            refund_completed: false,
          },
        ],
      },
    });
    const s = scoreCase(
      c,
      ok("SHIPPING_UPDATE", [order("EX-1", { outForDelivery: false })]),
    );
    expect(s.fields).toMatchObject({
      out_for_delivery: [0, 1],
      refund_completed: [1, 1],
    });
  });

  it("an expected null order number is right only when the AI gives none", () => {
    const c = evalCase({ expect: { orders: [{ order_number: null }] } });
    expect(scoreCase(c, ok("SHIPPING_UPDATE", [order(null)])).fields).toEqual({
      order_number: [1, 1],
    });
    expect(scoreCase(c, ok("SHIPPING_UPDATE", [order("EX-1")])).fields).toEqual(
      {
        order_number: [0, 1],
      },
    );
  });

  it("an error is scored as not answered", () => {
    const s = scoreCase(evalCase(), {
      ok: false,
      error: "llm_timeout",
      retryable: true,
      provider: "nvidia",
      ms: 20000,
    });
    expect(s).toMatchObject({
      ok: false,
      error: "llm_timeout",
      outcomeOk: false,
    });
  });
});

describe("summarize", () => {
  const promo = evalCase({
    id: "promo",
    subject: "Your order of savings: 50% off",
    text: "Shop now.",
    expect: { category: "PROMOTIONAL", outcome: "ignore", orders: undefined },
  });
  const shipped = evalCase({ id: "shipped" });
  const cases = [promo, shipped];

  it("adds up accuracy, false ignores, calibration and thresholds", () => {
    const results = [
      ok("PROMOTIONAL", [], 0.97, 200),
      ok("PROMOTIONAL", [], 0.86, 400), // wrong: an order email
    ];
    const report = summarize(
      cases,
      cases.map((c, i) => scoreCase(c, results[i]!)),
      results,
    );
    expect(report).toMatchObject({
      cases: 2,
      answered: 2,
      categoryAccuracy: 0.5,
      outcomeAccuracy: 1, // 0.86 < 0.9: the rules' "shipped" stands
      falseIgnores: [],
    });
    expect(report.ignoreThresholds).toEqual([
      { threshold: 0.7, rightlyIgnored: 1, wronglyIgnored: 1 },
      { threshold: 0.8, rightlyIgnored: 1, wronglyIgnored: 1 },
      { threshold: 0.85, rightlyIgnored: 1, wronglyIgnored: 1 },
      { threshold: 0.9, rightlyIgnored: 1, wronglyIgnored: 0 },
      { threshold: 0.95, rightlyIgnored: 1, wronglyIgnored: 0 },
    ]);
    const bucket = report.calibration.find((b) => b.from === 0.8)!;
    expect(bucket).toMatchObject({ count: 1, categoryAccuracy: 0 });
    expect(report.latencyMs.max).toBe(400);
    expect(report.mistakes.map((m) => m.id)).toEqual(["shipped"]);
  });

  it("counts errors and the rules baseline", () => {
    const results: UnderstandResult[] = [
      {
        ok: false,
        error: "llm_unavailable",
        retryable: true,
        provider: "nvidia",
        ms: 1,
      },
      ok("SHIPPING_UPDATE", [order("EX-1")]),
    ];
    const report = summarize(
      cases,
      cases.map((c, i) => scoreCase(c, results[i]!)),
      results,
    );
    expect(report.errors).toEqual({ llm_unavailable: 1 });
    expect(report.answered).toBe(1);
    // Rules read the promo's "your order" as an order: one of two right.
    expect(report.rulesOutcomeAccuracy).toBe(0.5);
  });

  it("the printed report holds no email text", () => {
    const results = [ok("PROMOTIONAL"), ok("SHIPPING_UPDATE", [order("EX-1")])];
    const text = formatReport(
      summarize(
        cases,
        cases.map((c, i) => scoreCase(c, results[i]!)),
        results,
      ),
      { provider: "nvidia", model: "m", set: "synthetic" },
    );
    expect(text).toContain("Category right");
    expect(text).not.toContain("Shop now");
    expect(text).not.toContain("has shipped");
  });
});
