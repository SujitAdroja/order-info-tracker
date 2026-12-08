import {
  CATEGORY_EMAIL_TYPE,
  type EmailUnderstanding,
  type UnderstoodOrder,
} from "@/lib/ingest/ai/schema";
import type { EmailType } from "@/lib/ingest/types";

/**
 * The AI says what an email is; this decides what the app does with that
 * (docs/AI_EMAIL_UNDERSTANDING_PLAN.md §3). It never picks a purchase: the
 * orders it passes on still go through pickMatch → planMerge → applyOrder.
 */

/**
 * How sure the AI must be that an email isn't about an order before we drop
 * it when the rules think it is. Below this, the rules' reading carries on,
 * so a real order email is never silently discarded on a guess.
 */
export const AI_IGNORE_MIN_CONFIDENCE = 0.9;

export type AiRoute =
  /** Not about an order (promotion, OTP, bank alert…): ignored. */
  | { kind: "ignore" }
  /** Use the AI's orders. */
  | {
      kind: "orders";
      orders: UnderstoodOrder[];
      /** A payment confirmation: update a known order, never create one. */
      matchOnly: boolean;
      /** The AI asked for a person to check: flag the purchase. */
      flagLowConfidence: boolean;
    }
  /** Fall back to the rule-based reader, with this email type. */
  | {
      kind: "rules";
      emailType: EmailType;
      matchOnly: boolean;
      /** Order-related but unclear: straight to Review, never applied. */
      forceReview: boolean;
    };

export function routeUnderstanding(
  u: EmailUnderstanding,
  rulesType: EmailType,
  /**
   * The rule-based reader found an order number in the email. Then the AI's
   * "not an order" never wins over the rules: the 7D evaluation showed text
   * inside an email can talk the model into "PROMOTIONAL, 100 % sure", so
   * confidence alone can't protect a real order.
   */
  opts: { hasOrderNumber?: boolean } = {},
): AiRoute {
  const aiType = CATEGORY_EMAIL_TYPE[u.category];
  const matchOnly = u.category === "PAYMENT_CONFIRMATION";

  // PROMOTIONAL / UNRELATED.
  if (aiType === "other") {
    return rulesType === "other" ||
      (u.confidence >= AI_IGNORE_MIN_CONFIDENCE && !opts.hasOrderNumber)
      ? { kind: "ignore" }
      : {
          kind: "rules",
          emailType: rulesType,
          matchOnly: false,
          forceReview: false,
        };
  }

  // UNCERTAIN: the rules' classification stands.
  if (aiType === null) {
    if (rulesType !== "other")
      return {
        kind: "rules",
        emailType: rulesType,
        matchOnly: false,
        forceReview: false,
      };
    return u.isOrderRelated
      ? {
          kind: "rules",
          emailType: "order_confirmation",
          matchOnly: false,
          forceReview: true,
        }
      : { kind: "ignore" };
  }

  // An order-related category.
  if (u.orders.length)
    return {
      kind: "orders",
      orders: u.orders,
      matchOnly,
      flagLowConfidence: u.requiresReview,
    };
  // It's about an order but the AI couldn't pull details: the rule-based
  // reader tries with the AI's email type (then Review if it can't place it).
  return { kind: "rules", emailType: aiType, matchOnly, forceReview: false };
}

/** What the app ends up doing with an email under this route. */
export type RouteOutcome = "ignore" | "process" | "review";

export function routeOutcome(route: AiRoute): RouteOutcome {
  if (route.kind === "ignore") return "ignore";
  if (route.kind === "rules" && route.forceReview) return "review";
  return "process";
}
