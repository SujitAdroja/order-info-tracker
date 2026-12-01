import type { PurchaseEventKind } from "@/lib/db/schema";
import { formatISODate, type ISODate } from "@/lib/dates";
import { RETURN_STAGE_LABELS, type ReturnStep } from "@/lib/purchases/journey";
import type { ReturnStage } from "@/lib/purchases/constants";

/**
 * An order's history (Phase D): one row per meaningful change, written in the
 * same transaction as the change, from the email pipeline or the user.
 */
export type PurchaseEventInput = {
  purchaseId: string;
  itemId?: string | null;
  inboundEmailId?: string | null;
  kind: PurchaseEventKind;
  source: "email" | "user";
  occurredOn: ISODate;
  before?: string | null;
  after?: string | null;
};

export type PurchaseEventView = {
  id: string;
  kind: PurchaseEventKind;
  source: "email" | "user";
  occurredOn: ISODate;
  before: string | null;
  after: string | null;
  itemName: string | null;
};

/** What a return step did, in the past tense. */
const STEP_DONE: Record<ReturnStep, string> = {
  start_refund: "Return requested",
  start_replacement: "Replacement requested",
  pickup_scheduled: "Pickup scheduled",
  picked_up: "Picked up",
  refund_started: "Refund started",
  refund_received: "Refund received",
  replacement_shipped: "Replacement shipped",
  replacement_delivered: "Replacement delivered",
  cancel_order: "Order cancelled",
  no_refund: "Nothing to refund",
  cancel_return: "Return cancelled",
  return_rejected: "Return rejected by the store",
  keep: "Keeping it",
  undo: "Undone",
};

const STAGE: Record<string, string> = {
  ordered: "Not delivered yet",
  shipped: "Shipped",
  out_for_delivery: "Out for delivery",
};

const FIELD: Record<string, string> = {
  storeName: "store",
  externalOrderId: "order number",
  orderDate: "order date",
  deliveryDate: "delivery date",
  currency: "currency",
  returnWindowDays: "return window",
  nonReturnable: "final sale",
  notes: "notes",
  items: "items",
};

/** One history line, in plain words. */
export function describeEvent(e: PurchaseEventView): string {
  const item = e.itemName ? `${e.itemName}: ` : "";
  switch (e.kind) {
    case "created":
      return e.source === "email" ? "Order added from an email" : "Order added";
    case "fulfillment":
      return STAGE[e.after ?? ""] ?? "Delivery status updated";
    case "delivered":
      // Gmail import: an old order with no delivery email (assumed).
      return e.before === "assumed"
        ? "Counted as delivered (imported order with no delivery email)"
        : "Delivered";
    case "return": {
      const done = STEP_DONE[e.after as ReturnStep];
      if (done) return `${item}${done}`;
      const stage = RETURN_STAGE_LABELS[e.after as ReturnStage];
      return `${item}${stage ?? "Return updated"}`;
    }
    case "edited": {
      const fields = (e.after ?? "")
        .split(",")
        .map((f) => FIELD[f.trim()] ?? null)
        .filter(Boolean);
      return fields.length
        ? `You edited the ${fields.join(", ")}`
        : "You edited the details";
    }
    case "email_matched":
      return "An email from Review was added to this order";
  }
}

/** "3 Mar · from an email" / "3 Mar · by you". */
export function eventMeta(e: PurchaseEventView): string {
  return `${formatISODate(e.occurredOn, "d MMM yyyy")} · ${
    e.source === "email" ? "from an email" : "by you"
  }`;
}
