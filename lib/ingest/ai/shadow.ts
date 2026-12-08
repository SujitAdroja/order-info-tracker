import { getDb } from "@/lib/db";
import { emailAiShadow } from "@/lib/db/schema";
import {
  routeOutcome,
  routeUnderstanding,
  type RouteOutcome,
} from "@/lib/ingest/ai/route";
import type { EmailAIProvider } from "@/lib/ingest/ai/types";
import type { UnderstandResult } from "@/lib/ingest/ai/understand-email";
import type { EmailType } from "@/lib/ingest/types";

/**
 * Phase 7E shadow mode: the AI reads the email, and we record what it would
 * have done next to what the rules do. It never changes the outcome. The
 * record holds no email content, order numbers or amounts: only categories,
 * outcomes and yes/no comparisons (docs/AI_EMAIL_PROGRESS.md).
 */

export type ShadowRules = {
  type: EmailType;
  /** Order number the rule-based reader finds, if any (compared, never stored). */
  orderNumber: string | null;
  /** Total the rule-based reader finds, if any (compared, never stored). */
  total: number | null;
};

export type ShadowRow = typeof emailAiShadow.$inferInsert;

const normId = (s: string) => s.replace(/[\s#-]/g, "").toUpperCase();

export function rulesOutcomeOf(type: EmailType): RouteOutcome {
  return type === "other" ? "ignore" : "process";
}

export function shadowRow(
  inboundEmailId: string,
  provider: Pick<EmailAIProvider, "name" | "model">,
  result: UnderstandResult,
  rules: ShadowRules,
): ShadowRow {
  const base = {
    inboundEmailId,
    provider: provider.name,
    model: provider.model,
    ms: Math.round(result.ms),
    rulesType: rules.type,
    rulesOutcome: rulesOutcomeOf(rules.type),
    rulesFoundOrderNumber: rules.orderNumber !== null,
  };
  if (!result.ok) return { ...base, errorCode: result.error };

  const u = result.understanding;
  const aiOrder = u.orders.find((o) => o.order.external_order_id)?.order;
  const aiNumber = aiOrder?.external_order_id ?? null;
  const aiTotal = u.orders.find((o) => o.order.total_amount != null)?.order
    .total_amount;
  return {
    ...base,
    errorCode: null,
    aiCategory: u.category,
    aiConfidence: u.confidence,
    aiOutcome: routeOutcome(
      routeUnderstanding(u, rules.type, {
        hasOrderNumber: rules.orderNumber !== null,
      }),
    ),
    aiOrderCount: Math.min(u.orders.length, 32767),
    aiFoundOrderNumber: aiNumber !== null,
    orderNumberAgrees:
      aiNumber && rules.orderNumber
        ? normId(aiNumber) === normId(rules.orderNumber)
        : null,
    totalAgrees:
      aiTotal != null && rules.total != null
        ? Math.abs(aiTotal - rules.total) < 1
        : null,
  };
}

/** Best effort: a failed write must never affect the email. */
export async function recordShadow(row: ShadowRow): Promise<void> {
  try {
    await getDb().insert(emailAiShadow).values(row).onConflictDoNothing();
  } catch (err) {
    console.warn(
      `[email-ai] shadow record failed: ${err instanceof Error ? err.name : "unknown"}`,
    );
  }
}
