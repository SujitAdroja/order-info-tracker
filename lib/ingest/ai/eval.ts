import { z } from "zod";
import { classifyEmail } from "@/lib/ingest/classify";
import { findOrderNumber } from "@/lib/ingest/generic-extract";
import {
  CATEGORY_EMAIL_TYPE,
  EMAIL_CATEGORIES,
  type EmailCategory,
  type EmailUnderstanding,
} from "@/lib/ingest/ai/schema";
import { routeUnderstanding } from "@/lib/ingest/ai/route";
import type { UnderstandResult } from "@/lib/ingest/ai/understand-email";
import type { EmailType } from "@/lib/ingest/types";

/**
 * Phase 7D: score the AI against labelled emails (docs/AI_EMAIL_PROGRESS.md).
 * Pure functions only; scripts/eval-email-ai.ts does the calls and the I/O.
 *
 * "Outcome" is what the app does with the email, which matters more than the
 * exact category: ignore it, send it to the order engine (process), or put
 * it in Review. The costly mistake is ignoring a real order email.
 */

export const EVAL_OUTCOMES = ["ignore", "process", "review"] as const;
export type EvalOutcome = (typeof EVAL_OUTCOMES)[number];

const oneOrMany = <T extends z.ZodType>(t: T) =>
  z
    .union([t, z.array(t).min(1)])
    .transform((v) => (Array.isArray(v) ? v : [v]));

const expectedOrder = z.object({
  order_number: z.string().nullable(),
  total_amount: z.number().nullable().optional(),
  currency: z.string().optional(),
  item_count: z.number().int().optional(),
  out_for_delivery: z.boolean().optional(),
  refund_completed: z.boolean().optional(),
});
export type ExpectedOrder = z.infer<typeof expectedOrder>;

export const evalCaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** Why the case exists (what makes it tricky). */
  note: z.string().optional(),
  from: z.email(),
  subject: z.string(),
  date: z.iso.datetime({ offset: true }),
  text: z.string().min(1),
  expect: z.object({
    /** Acceptable categories (more than one when it's honestly borderline). */
    category: oneOrMany(z.enum(EMAIL_CATEGORIES)),
    outcome: oneOrMany(z.enum(EVAL_OUTCOMES)),
    /** Orders a correct reading finds; omitted = don't score orders. */
    orders: z.array(expectedOrder).optional(),
  }),
});
export type EvalCase = z.output<typeof evalCaseSchema>;

export const evalFileSchema = z.array(evalCaseSchema);

export function senderDomain(from: string): string {
  return from.split("@")[1]!.toLowerCase();
}

/** What the rules alone would do (today's behaviour with AI off). */
export function rulesOutcome(c: Pick<EvalCase, "subject" | "text">): {
  rulesType: EmailType;
  outcome: EvalOutcome;
} {
  const rulesType = classifyEmail(c.subject, c.text);
  return { rulesType, outcome: rulesType === "other" ? "ignore" : "process" };
}

/** What the app does with the AI's reading (mirrors process.ts step 6). */
export function aiOutcome(
  u: EmailUnderstanding,
  rulesType: EmailType,
  c: Pick<EvalCase, "subject" | "text">,
): EvalOutcome {
  const route = routeUnderstanding(u, rulesType, {
    hasOrderNumber: findOrderNumber(c.subject, c.text) !== null,
  });
  if (route.kind === "ignore") return "ignore";
  if (route.kind === "rules" && route.forceReview) return "review";
  return "process";
}

const normId = (s: string | null | undefined) =>
  (s ?? "").replace(/[\s#-]/g, "").toUpperCase();

/** Whether a value the AI returned appears in the email (hallucination check). */
function inText(id: string, text: string): boolean {
  return normId(text).includes(normId(id));
}

export type FieldName =
  | "order_number"
  | "total_amount"
  | "currency"
  | "item_count"
  | "out_for_delivery"
  | "refund_completed";

export type CaseScore = {
  id: string;
  ok: boolean;
  error: string | null;
  ms: number;
  confidence: number | null;
  category: EmailCategory | null;
  categoryOk: boolean;
  rulesOutcome: EvalOutcome;
  outcome: EvalOutcome | null;
  outcomeOk: boolean;
  /** An email that should be processed or reviewed, ignored by the AI. */
  falseIgnore: boolean;
  /** Per field: [correct, scored]. */
  fields: Partial<Record<FieldName, [number, number]>>;
  /** Order numbers the AI returned that aren't in the email. */
  invented: string[];
};

function bump(
  fields: CaseScore["fields"],
  name: FieldName,
  correct: boolean,
): void {
  const [c, n] = fields[name] ?? [0, 0];
  fields[name] = [c + (correct ? 1 : 0), n + 1];
}

export function scoreCase(c: EvalCase, r: UnderstandResult): CaseScore {
  const rules = rulesOutcome(c);
  const base = {
    id: c.id,
    ms: r.ms,
    rulesOutcome: rules.outcome,
    fields: {},
    invented: [],
  };
  if (!r.ok)
    return {
      ...base,
      ok: false,
      error: r.error,
      confidence: null,
      category: null,
      categoryOk: false,
      outcome: null,
      outcomeOk: false,
      falseIgnore: false,
    };

  const u = r.understanding;
  const outcome = aiOutcome(u, rules.rulesType, c);
  const fields: CaseScore["fields"] = {};
  const invented = u.orders
    .map((o) => o.order.external_order_id)
    .filter((id): id is string => !!id && !inText(id, c.text));

  for (const want of c.expect.orders ?? []) {
    const got =
      u.orders.find(
        (o) =>
          want.order_number !== null &&
          normId(o.order.external_order_id) === normId(want.order_number),
      ) ?? (u.orders.length === 1 ? u.orders[0] : undefined);
    const order = got?.order;
    bump(
      fields,
      "order_number",
      normId(order?.external_order_id) === normId(want.order_number),
    );
    if (want.total_amount !== undefined)
      bump(
        fields,
        "total_amount",
        want.total_amount === null
          ? order?.total_amount == null
          : order?.total_amount != null &&
              Math.abs(order.total_amount - want.total_amount) < 0.01,
      );
    if (want.currency !== undefined)
      bump(fields, "currency", order?.currency === want.currency);
    if (want.item_count !== undefined)
      bump(fields, "item_count", order?.items.length === want.item_count);
    if (want.out_for_delivery !== undefined)
      bump(
        fields,
        "out_for_delivery",
        (got?.outForDelivery ?? false) === want.out_for_delivery,
      );
    if (want.refund_completed !== undefined)
      bump(
        fields,
        "refund_completed",
        (got?.refundCompleted ?? false) === want.refund_completed,
      );
  }

  return {
    ...base,
    ok: true,
    error: null,
    confidence: u.confidence,
    category: u.category,
    categoryOk: c.expect.category.includes(u.category),
    outcome,
    outcomeOk: c.expect.outcome.includes(outcome),
    falseIgnore: outcome === "ignore" && !c.expect.outcome.includes("ignore"),
    fields,
    invented,
  };
}

export const CONFIDENCE_BUCKETS = [0, 0.5, 0.65, 0.8, 0.9, 1.0001] as const;

/** For a candidate AI_IGNORE_MIN_CONFIDENCE: what overriding the rules would do. */
export type IgnoreThresholdRow = {
  threshold: number;
  /** Rules said order, AI said not-an-order with conf ≥ t, and it wasn't one. */
  rightlyIgnored: number;
  /** Same, but it was an order email: a lost order. */
  wronglyIgnored: number;
};

export type EvalReport = {
  cases: number;
  answered: number;
  errors: Record<string, number>;
  categoryAccuracy: number;
  outcomeAccuracy: number;
  rulesOutcomeAccuracy: number;
  falseIgnores: string[];
  rulesFalseIgnores: string[];
  fields: Partial<Record<FieldName, { correct: number; scored: number }>>;
  invented: { id: string; orderNumbers: string[] }[];
  calibration: {
    from: number;
    to: number;
    count: number;
    categoryAccuracy: number | null;
  }[];
  ignoreThresholds: IgnoreThresholdRow[];
  latencyMs: { p50: number; p95: number; max: number };
  mistakes: {
    id: string;
    expected: string;
    got: string;
    confidence: number | null;
  }[];
};

const ratio = (a: number, b: number) => (b ? a / b : 0);

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

export function summarize(
  cases: EvalCase[],
  scores: CaseScore[],
  results: UnderstandResult[],
): EvalReport {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const answered = scores.filter((s) => s.ok);
  const errors: Record<string, number> = {};
  for (const s of scores)
    if (s.error) errors[s.error] = (errors[s.error] ?? 0) + 1;

  const fields: EvalReport["fields"] = {};
  for (const s of answered)
    for (const [name, [c, n]] of Object.entries(s.fields) as [
      FieldName,
      [number, number],
    ][]) {
      const f = (fields[name] ??= { correct: 0, scored: 0 });
      f.correct += c;
      f.scored += n;
    }

  const calibration = CONFIDENCE_BUCKETS.slice(0, -1).map((from, i) => {
    const to = CONFIDENCE_BUCKETS[i + 1]!;
    const inBucket = answered.filter(
      (s) => s.confidence! >= from && s.confidence! < to,
    );
    return {
      from,
      to: Math.min(to, 1),
      count: inBucket.length,
      categoryAccuracy: inBucket.length
        ? ratio(inBucket.filter((s) => s.categoryOk).length, inBucket.length)
        : null,
    };
  });

  // Cases where the AI's "not an order" could override the rules' "order"
  // (not when the email has an order number: the guard in route.ts).
  const overrides = results.flatMap((r, i) => {
    const s = scores[i]!;
    if (!r.ok || s.rulesOutcome === "ignore") return [];
    if (CATEGORY_EMAIL_TYPE[r.understanding.category] !== "other") return [];
    const c = byId.get(s.id)!;
    if (findOrderNumber(c.subject, c.text) !== null) return [];
    return [
      {
        confidence: r.understanding.confidence,
        notAnOrder: c.expect.outcome.includes("ignore"),
      },
    ];
  });
  const ignoreThresholds = [0.7, 0.8, 0.85, 0.9, 0.95].map((threshold) => ({
    threshold,
    rightlyIgnored: overrides.filter(
      (o) => o.confidence >= threshold && o.notAnOrder,
    ).length,
    wronglyIgnored: overrides.filter(
      (o) => o.confidence >= threshold && !o.notAnOrder,
    ).length,
  }));

  const ms = answered.map((s) => s.ms).sort((a, b) => a - b);

  return {
    cases: scores.length,
    answered: answered.length,
    errors,
    categoryAccuracy: ratio(
      answered.filter((s) => s.categoryOk).length,
      answered.length,
    ),
    outcomeAccuracy: ratio(
      answered.filter((s) => s.outcomeOk).length,
      answered.length,
    ),
    rulesOutcomeAccuracy: ratio(
      scores.filter((s) =>
        byId.get(s.id)!.expect.outcome.includes(s.rulesOutcome),
      ).length,
      scores.length,
    ),
    falseIgnores: answered.filter((s) => s.falseIgnore).map((s) => s.id),
    rulesFalseIgnores: scores
      .filter(
        (s) =>
          s.rulesOutcome === "ignore" &&
          !byId.get(s.id)!.expect.outcome.includes("ignore"),
      )
      .map((s) => s.id),
    fields,
    invented: answered
      .filter((s) => s.invented.length)
      .map((s) => ({ id: s.id, orderNumbers: s.invented })),
    calibration,
    ignoreThresholds,
    latencyMs: {
      p50: percentile(ms, 0.5),
      p95: percentile(ms, 0.95),
      max: ms.at(-1) ?? 0,
    },
    mistakes: answered
      .filter((s) => !s.categoryOk || !s.outcomeOk)
      .map((s) => {
        const c = byId.get(s.id)!;
        return {
          id: s.id,
          expected: `${c.expect.category.join("|")} → ${c.expect.outcome.join("|")}`,
          got: `${s.category} → ${s.outcome}`,
          confidence: s.confidence,
        };
      }),
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** A short plain-text report for the terminal (no email content). */
export function formatReport(
  r: EvalReport,
  meta: { provider: string; model: string; set: string },
): string {
  const lines = [
    `Email AI evaluation — ${meta.provider} / ${meta.model} — ${meta.set} set`,
    ``,
    `Cases ${r.cases}, answered ${r.answered}` +
      (Object.keys(r.errors).length
        ? `, errors ${Object.entries(r.errors)
            .map(([k, v]) => `${k}×${v}`)
            .join(", ")}`
        : ""),
    `Category right        ${pct(r.categoryAccuracy)}`,
    `App outcome right     ${pct(r.outcomeAccuracy)}  (rules alone: ${pct(r.rulesOutcomeAccuracy)})`,
    `Order emails ignored  ${r.falseIgnores.length}${r.falseIgnores.length ? `  ← ${r.falseIgnores.join(", ")}` : ""}  (rules alone: ${r.rulesFalseIgnores.length})`,
    `Invented order nos.   ${r.invented.length}${r.invented.length ? `  ← ${r.invented.map((i) => i.id).join(", ")}` : ""}`,
    ``,
    `Fields (correct / scored):`,
    ...Object.entries(r.fields).map(
      ([k, v]) =>
        `  ${k.padEnd(18)} ${v.correct}/${v.scored}  ${pct(ratio(v.correct, v.scored))}`,
    ),
    ``,
    `Confidence vs category accuracy:`,
    ...r.calibration.map(
      (b) =>
        `  ${b.from.toFixed(2)}–${b.to.toFixed(2)}  n=${String(b.count).padStart(3)}  ${
          b.categoryAccuracy === null ? "–" : pct(b.categoryAccuracy)
        }`,
    ),
    ``,
    `AI "not an order" overriding the rules, by threshold:`,
    ...r.ignoreThresholds.map(
      (t) =>
        `  ≥ ${t.threshold.toFixed(2)}  rightly ignored ${t.rightlyIgnored}, wrongly ignored ${t.wronglyIgnored}`,
    ),
    ``,
    `Latency ms: p50 ${r.latencyMs.p50}, p95 ${r.latencyMs.p95}, max ${r.latencyMs.max}`,
  ];
  if (r.mistakes.length)
    lines.push(
      ``,
      `Mistakes (expected → got):`,
      ...r.mistakes.map(
        (m) =>
          `  ${m.id}: ${m.expected}  got ${m.got}  (conf ${m.confidence?.toFixed(2)})`,
      ),
    );
  return lines.join("\n");
}
