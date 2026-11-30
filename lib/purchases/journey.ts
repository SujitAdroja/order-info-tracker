import { addDaysISO, type ISODate } from "@/lib/dates";
import type { ItemStatus } from "@/lib/deadlines/compute";
import type { ReturnStage, ReturnType } from "@/lib/purchases/constants";

/**
 * An item's journey after delivery: a return for a refund or a replacement,
 * or the refund after a cancellation. Pure: the service and the email
 * pipeline both apply steps through `applyReturnStep`, so the rules live in
 * one place. Steps only move forward; "undo" is the one way back.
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
};

export type JourneyFields = Omit<JourneyItem, "quantity" | "unitPrice">;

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
};

/** Waiting on the store (pickup, refund or replacement), not finished. */
export function returnInProgress(i: Pick<JourneyItem, "returnStage">): boolean {
  return (
    i.returnStage !== null &&
    i.returnStage !== "refunded" &&
    i.returnStage !== "replaced"
  );
}

/** Money still to come back for this item (null when none is due). */
export function pendingRefund(
  i: Pick<
    JourneyItem,
    "returnType" | "returnStage" | "refundAmount" | "quantity" | "unitPrice"
  >,
): number | null {
  if (i.returnType !== "refund" || !returnInProgress(i)) return null;
  const amount = i.refundAmount ?? itemValue(i);
  return amount === null ? null : Number(amount);
}

/** Price × quantity, the default refund amount. */
export function itemValue(
  i: Pick<JourneyItem, "quantity" | "unitPrice">,
): string | null {
  return i.unitPrice === null
    ? null
    : (Number(i.unitPrice) * i.quantity).toFixed(2);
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
  if (i.returnStage === null) {
    if (i.itemStatus === "cancelled") return ["undo"];
    return ["start_refund", "start_replacement", "keep"];
  }
  // A delivered replacement is back in use, with a new return window.
  if (i.returnStage === "replaced") {
    return ["start_refund", "start_replacement", "keep"];
  }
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
  steps.push("undo");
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
    refundAmount: amount ?? item.refundAmount ?? itemValue(item),
  });
  const done = (fields: Partial<JourneyFields>): StepResult => ({
    ok: true,
    fields,
  });
  const no = (error: string): StepResult => ({ ok: false, error });

  switch (step) {
    case "start_refund":
    case "start_replacement": {
      if (stage !== null && stage !== "replaced") {
        return no("A return has already started.");
      }
      if (item.itemStatus === "cancelled")
        return no("The order was cancelled.");
      return done({
        // A second return on a replacement starts a fresh journey; the
        // replacement's delivery date stays (its window counted from it).
        ...EMPTY,
        replacementDeliveredOn: item.replacementDeliveredOn,
        itemStatus: "returned",
        returnType: step === "start_refund" ? "refund" : "replacement",
        returnStage: "requested",
        returnRequestedOn: on,
        refundAmount:
          step === "start_refund" ? (amount ?? itemValue(item)) : null,
      });
    }
    case "pickup_scheduled":
      if (!forward("pickup_scheduled")) return no("Already picked up.");
      return done({ returnStage: "pickup_scheduled", pickupOn: on });
    case "picked_up":
      if (stage === null) return no("Start a return first.");
      if (!forward("picked_up")) return no("Already past pickup.");
      return done({ returnStage: "picked_up", pickedUpOn: on });
    case "refund_started":
      if (type !== "refund" && item.itemStatus !== "cancelled") {
        return no("This isn't a refund.");
      }
      if (!forward("refund_started")) return no("The refund already started.");
      return done({ returnStage: "refund_started", ...refundDefaults(on) });
    case "refund_received":
      if (type !== "refund") return no("This isn't a refund.");
      if (stage === "refunded") return no("Already refunded.");
      return done({
        returnStage: "refunded",
        ...refundDefaults(item.refundStartedOn ?? on),
        refundReceivedOn: on,
      });
    case "replacement_shipped":
      if (type !== "replacement") return no("This isn't a replacement.");
      if (!forward("replacement_shipped")) return no("Already shipped.");
      return done({
        returnStage: "replacement_shipped",
        replacementShippedOn: on,
      });
    case "replacement_delivered":
      if (type !== "replacement") return no("This isn't a replacement.");
      if (stage === "replaced") return no("Already delivered.");
      // The new item is back in use: its return window starts again.
      return done({
        itemStatus: "active",
        returnStage: "replaced",
        replacementShippedOn: item.replacementShippedOn ?? on,
        replacementDeliveredOn: on,
      });
    case "cancel_order":
      if (stage !== null) return no("A return has already started.");
      return done({
        ...EMPTY,
        itemStatus: "cancelled",
        returnType: "refund",
        returnStage: "refund_started",
        refundStartedOn: on,
        refundExpectedBy:
          input.expectedBy ?? addDaysISO(on, REFUND_EXPECTED_DAYS),
        refundAmount: amount ?? itemValue(item),
      });
    case "no_refund":
      // Cash on delivery: nothing was paid, so nothing comes back.
      if (item.itemStatus !== "cancelled") return no("Only for cancellations.");
      return done({ ...EMPTY, itemStatus: "cancelled" });
    case "keep":
      if (stage !== null && stage !== "replaced") {
        return no("A return has already started.");
      }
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
  const reached = path.indexOf(i.returnStage);
  const dates: Record<ReturnStage, ISODate | null> = {
    requested: i.returnRequestedOn,
    pickup_scheduled: i.pickupOn,
    picked_up: i.pickedUpOn,
    refund_started: i.refundStartedOn,
    refunded: i.refundReceivedOn,
    replacement_shipped: i.replacementShippedOn,
    replaced: i.replacementDeliveredOn,
  };
  return path.map((stage, n) => ({
    stage,
    on: dates[stage],
    done: n <= reached,
  }));
}
