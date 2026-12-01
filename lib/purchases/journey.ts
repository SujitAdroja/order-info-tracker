import { addDaysISO, type ISODate } from "@/lib/dates";
import type { ItemStatus } from "@/lib/deadlines/compute";
import type { ReturnStage, ReturnType } from "@/lib/purchases/constants";

/**
 * An item's journey after delivery: a return for a refund or a replacement,
 * or the refund after a cancellation. Pure: the service and the email
 * pipeline both apply steps through `applyReturnStep`, so the rules live in
 * one place. Steps only move forward; "undo" is the one way back.
 *
 * Three separate things are tracked per item:
 * - the decision (`itemStatus`): undecided ("active"), kept, returned, cancelled;
 * - the return status (`returnStage`): requested → … → refunded / replaced,
 *   or closed as rejected / cancelled;
 * - fulfilment lives on the purchase (`shippingStatus`).
 * Asking for a return is not a return: the item only counts as returned once
 * it has gone back to the seller (picked up, or the refund has started).
 */

/** Typical time for a refund to reach a UPI/card/bank account in India. */
export const REFUND_EXPECTED_DAYS = 7;
/** "Not yet" on a refund check asks again this many days later. */
export const REFUND_RECHECK_DAYS = 3;

export type JourneyItem = {
  itemStatus: ItemStatus;
  quantity: number;
  unitPrice: string | null;
  returnType: ReturnType | null;
  returnStage: ReturnStage | null;
  returnRequestedOn: ISODate | null;
  pickupOn: ISODate | null;
  pickedUpOn: ISODate | null;
  refundStartedOn: ISODate | null;
  refundExpectedBy: ISODate | null;
  refundReceivedOn: ISODate | null;
  refundAmount: string | null;
  replacementShippedOn: ISODate | null;
  replacementDeliveredOn: ISODate | null;
  /** When a return was rejected or called off. */
  returnClosedOn: ISODate | null;
  /**
   * What was actually paid for this item (its share of the order total),
   * when known: the default refund instead of the list price.
   */
  paidValue?: string | null;
};

export type JourneyFields = Omit<
  JourneyItem,
  "quantity" | "unitPrice" | "paidValue"
>;

export const RETURN_STEPS = [
  "start_refund",
  "start_replacement",
  "pickup_scheduled",
  "picked_up",
  "refund_started",
  "refund_received",
  "replacement_shipped",
  "replacement_delivered",
  "cancel_order",
  "no_refund",
  "cancel_return",
  "return_rejected",
  "keep",
  "undo",
] as const;
export type ReturnStep = (typeof RETURN_STEPS)[number];

const REFUND_PATH: ReturnStage[] = [
  "requested",
  "pickup_scheduled",
  "picked_up",
  "refund_started",
  "refunded",
];
const REPLACEMENT_PATH: ReturnStage[] = [
  "requested",
  "pickup_scheduled",
  "picked_up",
  "replacement_shipped",
  "replaced",
];

const EMPTY: JourneyFields = {
  itemStatus: "active",
  returnType: null,
  returnStage: null,
  returnRequestedOn: null,
  pickupOn: null,
  pickedUpOn: null,
  refundStartedOn: null,
  refundExpectedBy: null,
  refundReceivedOn: null,
  refundAmount: null,
  replacementShippedOn: null,
  replacementDeliveredOn: null,
  returnClosedOn: null,
};

/** Stages that end a return without it being under way any more. */
const CLOSED: ReadonlySet<ReturnStage> = new Set([
  "refunded",
  "replaced",
  "rejected",
  "cancelled",
]);
/** After these the item is back in use, and a new return can start. */
const REOPENED: ReadonlySet<ReturnStage> = new Set([
  "replaced",
  "rejected",
  "cancelled",
]);

/** The item has gone back to the seller for good (refund path only). */
const GONE_BACK: ReadonlySet<ReturnStage> = new Set([
  "picked_up",
  "refund_started",
  "refunded",
]);

/**
 * The decision that follows from a return's progress: "returned" only once
 * the item has left for a refund; a replacement comes back, so it stays in use.
 */
function decisionFor(
  type: ReturnType | null,
  stage: ReturnStage | null,
): "active" | "returned" {
  return type === "refund" && stage !== null && GONE_BACK.has(stage)
    ? "returned"
    : "active";
}

/** No return under way: a new one can start, or the item can be kept. */
export function canStartReturn(
  i: Pick<JourneyItem, "itemStatus" | "returnStage">,
): boolean {
  return (
    i.itemStatus === "active" &&
    (i.returnStage === null || REOPENED.has(i.returnStage))
  );
}

/** Waiting on the store (pickup, refund or replacement), not finished. */
export function returnInProgress(i: Pick<JourneyItem, "returnStage">): boolean {
  return i.returnStage !== null && !CLOSED.has(i.returnStage);
}

/** Money still to come back for this item (null when none is due). */
export function pendingRefund(
  i: Pick<
    JourneyItem,
    | "returnType"
    | "returnStage"
    | "refundAmount"
    | "quantity"
    | "unitPrice"
    | "paidValue"
  >,
): number | null {
  if (i.returnType !== "refund" || !returnInProgress(i)) return null;
  const amount = i.refundAmount ?? defaultRefund(i);
  return amount === null ? null : Number(amount);
}

/** Price × quantity (the list value; see defaultRefund). */
export function itemValue(
  i: Pick<JourneyItem, "quantity" | "unitPrice">,
): string | null {
  return i.unitPrice === null
    ? null
    : (Number(i.unitPrice) * i.quantity).toFixed(2);
}

/**
 * Each item's share of what the order cost in the end (discounts, shipping
 * and taxes spread in proportion to the list prices), as "1024.57".
 * Null when it can't be worked out: no total, or an item without a price.
 */
export function paidValues(
  items: Pick<JourneyItem, "quantity" | "unitPrice">[],
  totalAmount: string | null,
): (string | null)[] {
  const total = totalAmount === null ? NaN : Number(totalAmount);
  const none = items.map(() => null);
  if (!(total > 0) || !items.length) return none;
  if (items.length === 1) return [total.toFixed(2)];
  const values = items.map((i) => itemValue(i));
  if (values.some((v) => v === null)) return none;
  const sum = values.reduce((a, v) => a + Number(v), 0);
  if (!(sum > 0)) return none;
  // Cents shared out so the shares add up to the total exactly.
  const cents = Math.round(total * 100);
  const shares = values.map((v) => Math.floor((Number(v) / sum) * cents));
  let left = cents - shares.reduce((a, c) => a + c, 0);
  for (let i = 0; left > 0; i = (i + 1) % shares.length, left--) shares[i]++;
  return shares.map((c) => (c / 100).toFixed(2));
}

/** The refund to suggest: what was paid for the item, else its list price. */
export function defaultRefund(
  i: Pick<JourneyItem, "quantity" | "unitPrice" | "paidValue">,
): string | null {
  return i.paidValue ?? itemValue(i);
}

function pathOf(type: ReturnType | null): ReturnStage[] {
  return type === "replacement" ? REPLACEMENT_PATH : REFUND_PATH;
}

function isAfter(
  type: ReturnType | null,
  current: ReturnStage | null,
  next: ReturnStage,
) {
  const path = pathOf(type);
  return current === null || path.indexOf(next) > path.indexOf(current);
}

/** The next buttons for an item, in display order. */
export function nextSteps(i: JourneyItem): ReturnStep[] {
  if (i.itemStatus === "kept") return ["undo"];
  // Nothing under way (never started, replaced, rejected or called off):
  // the item is in use and can be returned or kept.
  if (canStartReturn(i)) return ["start_refund", "start_replacement", "keep"];
  if (i.returnStage === null) return ["undo"]; // cancelled before any refund
  if (i.returnStage === "refunded") return ["undo"];
  if (i.itemStatus === "cancelled") {
    // Cancelled before delivery: only the refund matters.
    return ["refund_received", "no_refund"];
  }
  const after = (s: ReturnStage) => isAfter(i.returnType, i.returnStage, s);
  const steps: ReturnStep[] = [];
  if (after("pickup_scheduled") && i.returnStage === "requested") {
    steps.push("pickup_scheduled");
  }
  if (after("picked_up")) steps.push("picked_up");
  if (i.returnType === "refund") {
    if (after("refund_started")) steps.push("refund_started");
    steps.push("refund_received");
  } else {
    if (after("replacement_shipped")) steps.push("replacement_shipped");
    steps.push("replacement_delivered");
  }
  // Called off while the item is still here; rejected by the store any time.
  if (i.returnStage === "requested" || i.returnStage === "pickup_scheduled") {
    steps.push("cancel_return");
  }
  steps.push("return_rejected", "undo");
  return steps;
}

export type StepInput = {
  step: ReturnStep;
  /** The day it happened (or the scheduled pickup day). */
  on: ISODate;
  /** Refund amount, when the user or an email says it. */
  amount?: string | null;
  /** Refund "expected by", when an email states it. */
  expectedBy?: ISODate | null;
};

export type StepResult =
  { ok: true; fields: Partial<JourneyFields> } | { ok: false; error: string };

/**
 * The fields a step changes. Steps that would go backwards are rejected
 * (a late "picked up" email can't undo "refund started"), so emails and
 * taps can arrive in any order.
 */
export function applyReturnStep(
  item: JourneyItem,
  input: StepInput,
): StepResult {
  const { step, on } = input;
  const amount = input.amount ?? null;
  const type = item.returnType;
  const stage = item.returnStage;
  const forward = (next: ReturnStage) => isAfter(type, stage, next);
  const refundDefaults = (startedOn: ISODate) => ({
    refundStartedOn: item.refundStartedOn ?? startedOn,
    refundExpectedBy:
      input.expectedBy ??
      item.refundExpectedBy ??
      addDaysISO(startedOn, REFUND_EXPECTED_DAYS),
    refundAmount: amount ?? item.refundAmount ?? defaultRefund(item),
  });
  const done = (fields: Partial<JourneyFields>): StepResult => ({
    ok: true,
    fields,
  });
  const no = (error: string): StepResult => ({ ok: false, error });

  switch (step) {
    case "start_refund":
    case "start_replacement": {
      if (item.itemStatus === "cancelled")
        return no("The order was cancelled.");
      if (!canStartReturn(item)) return no("A return has already started.");
      return done({
        // A new return after a replacement, a rejection or a called-off
        // return starts afresh; the replacement's delivery date stays (its
        // window counted from it).
        ...EMPTY,
        replacementDeliveredOn: item.replacementDeliveredOn,
        // Asked for, not returned yet: the decision follows the pickup.
        itemStatus: "active",
        returnType: step === "start_refund" ? "refund" : "replacement",
        returnStage: "requested",
        returnRequestedOn: on,
        refundAmount:
          step === "start_refund" ? (amount ?? defaultRefund(item)) : null,
      });
    }
    case "pickup_scheduled":
      if (!forward("pickup_scheduled")) return no("Already picked up.");
      return done({ returnStage: "pickup_scheduled", pickupOn: on });
    case "picked_up":
      if (stage === null) return no("Start a return first.");
      if (!forward("picked_up")) return no("Already past pickup.");
      return done({
        returnStage: "picked_up",
        pickedUpOn: on,
        itemStatus: decisionFor(type, "picked_up"),
      });
    case "refund_started":
      if (type !== "refund" && item.itemStatus !== "cancelled") {
        return no("This isn't a refund.");
      }
      if (!forward("refund_started")) return no("The refund already started.");
      return done({
        returnStage: "refund_started",
        ...refundDefaults(on),
        ...(item.itemStatus === "cancelled" ? {} : { itemStatus: "returned" }),
      });
    case "refund_received":
      if (type !== "refund") return no("This isn't a refund.");
      if (stage === "refunded") return no("Already refunded.");
      if (stage !== null && CLOSED.has(stage))
        return no("No return under way.");
      return done({
        ...(item.itemStatus === "cancelled" ? {} : { itemStatus: "returned" }),
        returnStage: "refunded",
        ...refundDefaults(item.refundStartedOn ?? on),
        refundReceivedOn: on,
      });
    case "replacement_shipped":
      if (type !== "replacement") return no("This isn't a replacement.");
      if (stage !== null && CLOSED.has(stage))
        return no("No return under way.");
      if (!forward("replacement_shipped")) return no("Already shipped.");
      return done({
        returnStage: "replacement_shipped",
        replacementShippedOn: on,
      });
    case "replacement_delivered":
      if (type !== "replacement") return no("This isn't a replacement.");
      if (stage === "replaced") return no("Already delivered.");
      if (stage !== null && CLOSED.has(stage))
        return no("No return under way.");
      // The new item is back in use: its return window starts again.
      return done({
        itemStatus: "active",
        returnStage: "replaced",
        replacementShippedOn: item.replacementShippedOn ?? on,
        replacementDeliveredOn: on,
      });
    case "cancel_order":
      if (stage !== null && !REOPENED.has(stage)) {
        return no("A return has already started.");
      }
      return done({
        ...EMPTY,
        itemStatus: "cancelled",
        returnType: "refund",
        returnStage: "refund_started",
        refundStartedOn: on,
        refundExpectedBy:
          input.expectedBy ?? addDaysISO(on, REFUND_EXPECTED_DAYS),
        refundAmount: amount ?? defaultRefund(item),
      });
    case "no_refund":
      // Cash on delivery: nothing was paid, so nothing comes back.
      if (item.itemStatus !== "cancelled") return no("Only for cancellations.");
      return done({ ...EMPTY, itemStatus: "cancelled" });
    case "cancel_return":
      // Only while the item is still with the user.
      if (stage !== "requested" && stage !== "pickup_scheduled") {
        return no("The item has already gone back.");
      }
      return done({
        itemStatus: "active",
        returnStage: "cancelled",
        returnClosedOn: on,
        refundExpectedBy: null,
        refundAmount: null,
      });
    case "return_rejected":
      if (item.itemStatus === "cancelled" || !returnInProgress(item)) {
        return no("No return under way.");
      }
      // The store kept no item and owes nothing: it's back in use.
      return done({
        itemStatus: "active",
        returnStage: "rejected",
        returnClosedOn: on,
        refundExpectedBy: null,
      });
    case "keep":
      if (!canStartReturn(item)) return no("A return has already started.");
      return done({ itemStatus: "kept" });
    case "undo":
      return done({ ...EMPTY });
  }
}

/** "Not yet" on a refund check: ask again a few days later. */
export function refundRecheck(today: ISODate): ISODate {
  return addDaysISO(today, REFUND_RECHECK_DAYS);
}

export const RETURN_STAGE_LABELS: Record<ReturnStage, string> = {
  requested: "Return requested",
  pickup_scheduled: "Pickup scheduled",
  picked_up: "Picked up",
  refund_started: "Refund started",
  refunded: "Refund received",
  replacement_shipped: "Replacement shipped",
  replaced: "Replacement delivered",
  rejected: "Return rejected",
  cancelled: "Return cancelled",
};

export const RETURN_STEP_LABELS: Record<ReturnStep, string> = {
  start_refund: "Return for refund",
  start_replacement: "Replace",
  pickup_scheduled: "Pickup scheduled",
  picked_up: "Picked up",
  refund_started: "Refund started",
  refund_received: "Got the refund",
  replacement_shipped: "Replacement shipped",
  replacement_delivered: "Replacement arrived",
  cancel_order: "Order cancelled",
  no_refund: "Nothing was paid",
  cancel_return: "Cancel return",
  return_rejected: "Store rejected it",
  keep: "Keeping it",
  undo: "Undo",
};

/** The steps a journey went through, with their dates, for the timeline. */
export function journeySteps(
  i: JourneyItem,
): { stage: ReturnStage; on: ISODate | null; done: boolean }[] {
  if (!i.returnStage) return [];
  const path =
    i.itemStatus === "cancelled"
      ? (["refund_started", "refunded"] as ReturnStage[])
      : pathOf(i.returnType);
  const dates: Record<ReturnStage, ISODate | null> = {
    requested: i.returnRequestedOn,
    pickup_scheduled: i.pickupOn,
    picked_up: i.pickedUpOn,
    refund_started: i.refundStartedOn,
    refunded: i.refundReceivedOn,
    replacement_shipped: i.replacementShippedOn,
    replaced: i.replacementDeliveredOn,
    rejected: i.returnClosedOn,
    cancelled: i.returnClosedOn,
  };
  if (i.returnStage === "rejected" || i.returnStage === "cancelled") {
    // Closed early: the steps it reached, then how it ended.
    return [
      ...path
        .filter((stage) => dates[stage] !== null)
        .map((stage) => ({ stage, on: dates[stage], done: true })),
      { stage: i.returnStage, on: i.returnClosedOn, done: true },
    ];
  }
  const reached = path.indexOf(i.returnStage);
  return path.map((stage, n) => ({
    stage,
    on: dates[stage],
    done: n <= reached,
  }));
}
