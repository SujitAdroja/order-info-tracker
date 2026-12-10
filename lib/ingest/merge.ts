import type { ISODate } from "@/lib/dates";
import type { ItemStatus } from "@/lib/deadlines/compute";
import type { EmailReviewReason } from "@/lib/db/schema";
import type { ReturnProgress } from "@/lib/ingest/return-progress";
import type { ParsedItem, ParsedOrder } from "@/lib/ingest/types";
import { laterShippingStatus } from "@/lib/purchases/order-stage";
import type {
  ReturnStage,
  ReturnType,
  ShippingStatus,
} from "@/lib/purchases/constants";
import {
  canStartReturn,
  returnInProgress,
  type ReturnStep,
} from "@/lib/purchases/journey";

/**
 * Section 6.4 merge rules, as a pure decision. The DB layer (upsert.ts)
 * applies the plan and recomputes deadlines.
 */

export const LOW_CONFIDENCE = 0.7;

export type ReviewReason =
  | "low_confidence"
  | "no_items"
  | "missing_order_date"
  | "unknown_return_window"
  | "image_only"
  | "llm_unavailable"
  | "llm_cap_reached";

export const REVIEW_REASON_LABELS: Record<ReviewReason, string> = {
  low_confidence: "We weren't sure we read this email correctly.",
  no_items: "We couldn't find the item names.",
  missing_order_date:
    "We couldn't find the order date, so we used the email's date.",
  unknown_return_window: "We don't know the return window.",
  image_only: "The order details were in images we couldn't read.",
  llm_unavailable: "Automatic reading isn't available for this store yet.",
  llm_cap_reached: "We hit today's limit for automatic reading.",
};

export type ExistingPurchase = {
  status: string;
  shippingStatus: ShippingStatus;
  orderDate: ISODate;
  orderDateEstimated?: boolean;
  deliveryDate: ISODate | null;
  deliveryDateEstimated: boolean;
  currency: string | null;
  totalAmount: string | null;
  externalOrderId: string | null;
  returnWindowDays: number | null;
  returnWindowSource: string | null;
  userEditedFields: string[];
  items: {
    id: string;
    name: string;
    itemStatus: ItemStatus;
    returnType?: ReturnType | null;
    returnStage?: ReturnStage | null;
  }[];
};

export type PurchaseFields = {
  orderDate?: ISODate;
  orderDateEstimated?: boolean;
  shippingStatus?: ShippingStatus;
  shippedOn?: ISODate;
  outForDeliveryOn?: ISODate;
  deliveryDate?: ISODate | null;
  deliveryDateEstimated?: boolean;
  currency?: string | null;
  totalAmount?: string | null;
  externalOrderId?: string | null;
  returnWindowDays?: number | null;
  returnWindowSource?: "email" | null;
  nonReturnable?: boolean;
};

export type MergePlan =
  | { kind: "ignore"; reason: "not_a_purchase" | "payment_unmatched" }
  /** Not safe to apply on our own: the user decides under Review. */
  | { kind: "review"; reason: EmailReviewReason }
  | {
      kind: "create";
      fields: Required<
        Pick<
          PurchaseFields,
          "orderDate" | "deliveryDate" | "deliveryDateEstimated"
        >
      > &
        PurchaseFields;
      items: ParsedItem[];
      reviewReasons: ReviewReason[];
    }
  | {
      kind: "update";
      fields: PurchaseFields;
      addItems: ParsedItem[];
      /**
       * Journey steps per item, applied in order (lib/purchases/journey.ts).
       * `id: null` = the purchase has no items yet: one is added for it.
       */
      itemSteps: { id: string | null; steps: ReturnStep[] }[];
      /** Refund amount stated by the email (single item only). */
      refundAmount?: string | null;
      /** The day a "pickup_scheduled" step is for (not the email's date). */
      pickupOn?: ISODate;
    };

const UPDATE_TYPES = new Set(["cancelled", "refund", "return_initiated"]);

const toMoney = (n: number | null) => (n === null ? null : n.toFixed(2));

function tokens(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1),
  );
}

/** Fuzzy item-name match for partial cancellations/returns (6.4). */
export function itemNamesMatch(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return false;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  const smaller = Math.min(ta.size, tb.size);
  return shared / smaller >= 0.6;
}

function sameMoney(a: string | null, b: number | null): boolean {
  return a !== null && b !== null && Math.abs(Number(a) - b) < 0.005;
}

/**
 * Enough to recognise the order later: its number, its items, or its amount
 * and date. Without any of these a new purchase would be a guess.
 */
export function hasOrderIdentity(order: ParsedOrder): boolean {
  return (
    Boolean(order.external_order_id) ||
    order.items.length > 0 ||
    (order.total_amount !== null && order.order_date !== null)
  );
}

/** A purchase an email might belong to, as found by the store lookup. */
export type MatchCandidate = {
  id: string;
  orderDate: ISODate;
  totalAmount: string | null;
  externalOrderId: string | null;
  deliveryDate: ISODate | null;
  deliveryDateEstimated: boolean;
  items: { name: string }[];
};

export type MatchResult =
  | { kind: "match"; id: string }
  | { kind: "ambiguous"; ids: string[] }
  | { kind: "none" };

/**
 * Which order an email belongs to, among the same store's purchases (the
 * caller has already tried the order number). Secondary signals only; when
 * two or more fit equally, it's ambiguous and never merged automatically.
 */
export function pickMatch(
  order: ParsedOrder,
  candidates: MatchCandidate[],
  diffDays: (a: ISODate, b: ISODate) => number,
): MatchResult {
  const decide = (fits: MatchCandidate[]): MatchResult =>
    fits.length === 1
      ? { kind: "match", id: fits[0].id }
      : { kind: "ambiguous", ids: fits.map((c) => c.id) };

  // Same date (±1 day) and total: the same order sent again.
  if (
    !order.external_order_id &&
    order.order_date &&
    order.total_amount !== null
  ) {
    const same = candidates.filter((c) => looselyMatches(c, order, diffDays));
    if (same.length) return decide(same);
  }

  // A status email naming the item: the order with that item. An order we
  // know by a *different* number is a different order.
  if (!STATUS_TYPES.has(order.email_type) || !order.items.length) {
    return { kind: "none" };
  }
  const sameItem = candidates.filter(
    (c) =>
      !(order.external_order_id && c.externalOrderId) &&
      c.items.some((i) =>
        order.items.some((o) => itemNamesMatch(i.name, o.name)),
      ),
  );
  if (sameItem.length <= 1) {
    return sameItem.length ? decide(sameItem) : { kind: "none" };
  }
  // Several orders of the same item: a shipping update fits the one still
  // on its way, if exactly one is.
  if (order.email_type === "shipped" || order.email_type === "delivered") {
    const inTransit = sameItem.filter(
      (c) => c.deliveryDate === null || c.deliveryDateEstimated,
    );
    if (inTransit.length === 1) return decide(inTransit);
  }
  return decide(sameItem);
}

/** Emails that change an existing order rather than describe a new one. */
const STATUS_TYPES = new Set([
  "shipped",
  "delivered",
  "cancelled",
  "refund",
  "return_initiated",
]);

/** Dedupe without an order id: same store, order date ±1 day, same total. */
export function looselyMatches(
  existing: { orderDate: ISODate; totalAmount: string | null },
  order: ParsedOrder,
  diffDays: (a: ISODate, b: ISODate) => number,
): boolean {
  if (!order.order_date || order.total_amount === null) return false;
  return (
    Math.abs(diffDays(existing.orderDate, order.order_date)) <= 1 &&
    sameMoney(existing.totalAmount, order.total_amount)
  );
}

export type MergeContext = {
  emailDate: ISODate | null;
  today: ISODate;
  /** A "shipped" email that says the parcel is out for delivery today. */
  outForDelivery?: boolean;
  /** A "refund" email that says the money was credited (not just started). */
  refundCompleted?: boolean;
  /** A return or refund email about the request or pickup, not the money. */
  returnProgress?: ReturnProgress | null;
  /**
   * A payment confirmation (Phase 7): it may fill in an order we already
   * track, but never creates one; unmatched ones are ignored (owner, 8 Dec 2026).
   */
  matchOnly?: boolean;
};

/** Order-tracking stage an email implies (delivered is a delivery date, not a stage). */
export function shippingStatusFrom(
  order: ParsedOrder,
  ctx: MergeContext,
): ShippingStatus | null {
  // "Delivered" is the delivery date itself (set below), never a stage here.
  if (order.email_type === "shipped")
    return ctx.outForDelivery ? "out_for_delivery" : "shipped";
  return null;
}

export function planMerge(
  existing: ExistingPurchase | null,
  order: ParsedOrder,
  ctx: MergeContext,
): MergePlan {
  if (
    order.email_type === "other" ||
    order.email_type === "gmail_verification"
  ) {
    return { kind: "ignore", reason: "not_a_purchase" };
  }
  if (!existing) {
    if (ctx.matchOnly) return { kind: "ignore", reason: "payment_unmatched" };
    // A cancellation/refund for an order we never saw: the user says which.
    if (UPDATE_TYPES.has(order.email_type)) {
      return { kind: "review", reason: "unmatched_order" };
    }
    // Too little to tell what order this is: don't invent one.
    if (!hasOrderIdentity(order)) {
      return { kind: "review", reason: "insufficient_order_identity" };
    }
    return planCreate(order, ctx);
  }
  return planUpdate(existing, order, ctx);
}

function planCreate(order: ParsedOrder, ctx: MergeContext): MergePlan {
  const reasons: ReviewReason[] = [];
  const delivered = order.email_type === "delivered";
  const actualDelivery =
    order.delivery_date ?? (delivered ? (ctx.emailDate ?? ctx.today) : null);

  // No order date in the email: the email's date stands in, marked as an
  // estimate (shown with "~") rather than sent to review.
  const orderDateEstimated = !order.order_date;
  const orderDate =
    order.order_date ?? actualDelivery ?? ctx.emailDate ?? ctx.today;
  // Never let a delivery date precede the order date.
  const delivery = actualDelivery ?? order.expected_delivery_date;
  const deliveryDate = delivery && delivery >= orderDate ? delivery : null;

  if (order.items.length === 0) reasons.push("no_items");
  if (order.confidence < LOW_CONFIDENCE) reasons.push("low_confidence");

  return {
    kind: "create",
    fields: {
      orderDate,
      orderDateEstimated,
      shippingStatus: shippingStatusFrom(order, ctx) ?? "ordered",
      ...stageDates(shippingStatusFrom(order, ctx), ctx),
      deliveryDate,
      deliveryDateEstimated: deliveryDate !== null && !actualDelivery,
      currency: order.currency,
      totalAmount: toMoney(order.total_amount),
      externalOrderId: order.external_order_id,
      returnWindowDays: order.return_window_days_stated,
      returnWindowSource:
        order.return_window_days_stated !== null ? "email" : null,
      nonReturnable:
        order.items.length > 0 && order.items.every((i) => i.non_returnable),
    },
    items: order.items,
    reviewReasons: reasons,
  };
}

function planUpdate(
  existing: ExistingPurchase,
  order: ParsedOrder,
  ctx: MergeContext,
): MergePlan {
  const edited = new Set(existing.userEditedFields);
  const fields: PurchaseFields = {};
  const canSet = (field: string) => !edited.has(field);

  // Fill missing fields from any email type; never overwrite user edits (EC-DATE-10).
  if (
    !existing.externalOrderId &&
    order.external_order_id &&
    canSet("externalOrderId")
  ) {
    fields.externalOrderId = order.external_order_id;
  }
  if (!existing.currency && order.currency && canSet("currency")) {
    fields.currency = order.currency;
  }
  if (existing.totalAmount === null && order.total_amount !== null) {
    fields.totalAmount = toMoney(order.total_amount);
  }
  if (
    order.return_window_days_stated !== null &&
    canSet("returnWindowDays") &&
    existing.returnWindowSource !== "user" &&
    existing.returnWindowDays !== order.return_window_days_stated
  ) {
    fields.returnWindowDays = order.return_window_days_stated;
    fields.returnWindowSource = "email";
  }

  // A real order date replaces an estimated one (never one the user typed).
  if (
    existing.orderDateEstimated &&
    order.order_date &&
    canSet("orderDate") &&
    (existing.deliveryDate === null ||
      order.order_date <= existing.deliveryDate)
  ) {
    fields.orderDate = order.order_date;
    fields.orderDateEstimated = false;
  }

  // Order tracking: shipped / out for delivery only move forward.
  const stage = shippingStatusFrom(order, ctx);
  if (stage) {
    const next = laterShippingStatus(existing.shippingStatus, stage);
    if (next !== existing.shippingStatus) {
      fields.shippingStatus = next;
      Object.assign(fields, stageDates(next, ctx));
    }
  }

  // Delivery dates (EC-ING-03, EC-DATE-01).
  if (canSet("deliveryDate")) {
    if (order.email_type === "delivered") {
      const date = order.delivery_date ?? ctx.emailDate ?? ctx.today;
      if (date >= existing.orderDate) {
        fields.deliveryDate = date;
        fields.deliveryDateEstimated = false;
      }
    } else if (
      order.delivery_date &&
      existing.deliveryDateEstimated !== false
    ) {
      fields.deliveryDate = order.delivery_date;
      fields.deliveryDateEstimated = false;
    } else if (
      order.expected_delivery_date &&
      (existing.deliveryDate === null || existing.deliveryDateEstimated) &&
      order.expected_delivery_date >= existing.orderDate
    ) {
      fields.deliveryDate = order.expected_delivery_date;
      fields.deliveryDateEstimated = true;
    }
  }

  // Items: add when we had none (e.g. created from a "shipped" email).
  const addItems =
    existing.items.length === 0 && canSet("items") ? order.items : [];

  // Cancellation, return and refund emails move items along their journey.
  const itemSteps: { id: string | null; steps: ReturnStep[] }[] = [];
  const named = order.items.map((x) => x.name);
  const pick = (ok: (i: ExistingPurchase["items"][number]) => boolean) => {
    const pool = existing.items.filter(ok);
    return named.length
      ? pool.filter((i) => named.some((n) => itemNamesMatch(i.name, n)))
      : pool;
  };
  // In use with no return under way (incl. after a rejected or called-off one).
  const fresh = (i: ExistingPurchase["items"][number]) =>
    canStartReturn({
      itemStatus: i.itemStatus,
      returnStage: i.returnStage ?? null,
    });

  const progress =
    order.email_type === "refund" || order.email_type === "return_initiated"
      ? (ctx.returnProgress ?? null)
      : null;
  let pickupOn: ISODate | undefined;

  if (progress) {
    // A pickup without a day stays "requested": the day drives a reminder.
    const next: ReturnStep[] = [];
    if (progress.step === "picked_up") next.push("picked_up");
    if (progress.step === "pickup_scheduled" && progress.on) {
      next.push("pickup_scheduled");
      pickupOn = progress.on;
    }
    for (const i of pick(
      (i) =>
        fresh(i) || returnInProgress({ returnStage: i.returnStage ?? null }),
    )) {
      const steps: ReturnStep[] = fresh(i) ? ["start_refund", ...next] : next;
      if (steps.length) itemSteps.push({ id: i.id, steps });
    }
    if (!existing.items.length)
      itemSteps.push({ id: null, steps: ["start_refund", ...next] });
  } else if (order.email_type === "cancelled") {
    for (const i of pick(fresh))
      itemSteps.push({ id: i.id, steps: ["cancel_order"] });
    if (!existing.items.length)
      itemSteps.push({ id: null, steps: ["cancel_order"] });
  } else if (order.email_type === "return_initiated") {
    for (const i of pick(fresh))
      itemSteps.push({ id: i.id, steps: ["start_refund"] });
    if (!existing.items.length)
      itemSteps.push({ id: null, steps: ["start_refund"] });
  } else if (order.email_type === "refund") {
    const last: ReturnStep = ctx.refundCompleted
      ? "refund_received"
      : "refund_started";
    for (const i of pick(
      (i) =>
        fresh(i) ||
        (i.returnType === "refund" &&
          returnInProgress({ returnStage: i.returnStage ?? null })),
    )) {
      itemSteps.push({
        id: i.id,
        steps: fresh(i) ? ["start_refund", last] : [last],
      });
    }
    if (!existing.items.length) {
      itemSteps.push({ id: null, steps: ["start_refund", last] });
    }
  }
  const refundAmount =
    itemSteps.length === 1 &&
    (order.email_type === "refund" || order.email_type === "cancelled") &&
    order.total_amount !== null
      ? toMoney(order.total_amount)
      : null;

  return {
    kind: "update",
    fields,
    addItems,
    itemSteps,
    refundAmount,
    ...(pickupOn ? { pickupOn } : {}),
  };
}

/** The date a shipping stage was reached, for the order timeline. */
function stageDates(
  stage: ShippingStatus | null,
  ctx: MergeContext,
): Pick<PurchaseFields, "shippedOn" | "outForDeliveryOn"> {
  const on = ctx.emailDate ?? ctx.today;
  if (stage === "shipped") return { shippedOn: on };
  if (stage === "out_for_delivery")
    return { shippedOn: on, outForDeliveryOn: on };
  return {};
}
