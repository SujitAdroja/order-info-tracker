import type { ISODate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { daysUntil, type ReminderKind } from "@/lib/reminders/schedule";

/** Section 9 "Notification content". Plain text only; never HTML from emails. */

export type ReminderContext = {
  kind: ReminderKind | "claim_followup";
  purchaseId: string;
  storeName: string;
  itemName: string | null;
  totalAmount: string | null;
  currency: string | null;
  returnDeadline: ISODate | null;
  warrantyEnd: ISODate | null;
  /** Item-level checks (pickup, refund). */
  itemId?: string | null;
  refundAmount?: string | null;
};

/** Lock-screen buttons, handled by public/sw.js → /api/notifications/action. */
export type NotificationAction =
  | "start_return"
  | "kept"
  | "arrived"
  | "not_delivered"
  | "picked_up"
  | "not_picked_up"
  | "refund_received"
  | "refund_not_yet";

export type NotificationMessage = {
  title: string;
  body: string;
  url: string;
  tag: string;
  /** Lock-screen buttons (where supported). */
  actions: { action: NotificationAction; title: string }[];
  purchaseId: string | null;
  itemId?: string | null;
};

function inDays(days: number, what: string): string {
  if (days <= 0) return `${what} today`;
  if (days === 1) return `${what} tomorrow`;
  return `${what} in ${days} days`;
}

export function reminderMessage(
  ctx: ReminderContext,
  timeZone: string,
  now: Date,
): NotificationMessage {
  const parts = [
    ctx.itemName,
    ctx.storeName,
    formatMoney(ctx.totalAmount, ctx.currency),
  ];
  const body = parts.filter(Boolean).join(" · ");
  const url = `/purchases/${ctx.purchaseId}`;
  const base = {
    body,
    url,
    purchaseId: ctx.purchaseId,
    actions: [] as NotificationMessage["actions"],
  };

  switch (ctx.kind) {
    case "return": {
      const days = ctx.returnDeadline
        ? daysUntil(ctx.returnDeadline, timeZone, now)
        : 0;
      return {
        ...base,
        title: inDays(days, "Return window closes"),
        tag: `return-${ctx.purchaseId}`,
        actions: [
          { action: "start_return", title: "Start return" },
          { action: "kept", title: "Keeping it" },
        ],
      };
    }
    case "warranty": {
      const days = ctx.warrantyEnd
        ? daysUntil(ctx.warrantyEnd, timeZone, now)
        : 0;
      return {
        ...base,
        title: inDays(days, "Warranty ends"),
        tag: `warranty-${ctx.purchaseId}`,
      };
    }
    case "review_needed":
      return {
        ...base,
        title: "Please check this purchase",
        body: body
          ? `${body} — confirm the details so we can remind you on time`
          : "Confirm the details so we can remind you on time",
        tag: `review-${ctx.purchaseId}`,
      };
    case "delivery_check":
      return {
        ...base,
        title: "Did your order arrive?",
        body: body || "Tell us so the return window counts from the right day",
        tag: `delivery-${ctx.purchaseId}`,
        actions: [
          { action: "arrived", title: "Arrived" },
          { action: "not_delivered", title: "Not yet" },
        ],
      };
    case "pickup_check":
      return {
        ...base,
        title: "Was your return picked up?",
        body: [ctx.itemName, ctx.storeName].filter(Boolean).join(" · "),
        tag: `pickup-${ctx.itemId ?? ctx.purchaseId}`,
        itemId: ctx.itemId ?? null,
        actions: [
          { action: "picked_up", title: "Picked up" },
          { action: "not_picked_up", title: "Not yet" },
        ],
      };
    case "refund_check": {
      const amount = formatMoney(ctx.refundAmount ?? null, ctx.currency);
      return {
        ...base,
        title: amount
          ? `Did you get your ${amount} refund?`
          : "Did you get your refund?",
        body: [ctx.itemName, ctx.storeName].filter(Boolean).join(" · "),
        tag: `refund-${ctx.itemId ?? ctx.purchaseId}`,
        itemId: ctx.itemId ?? null,
        actions: [
          { action: "refund_received", title: "Got it" },
          { action: "refund_not_yet", title: "Not yet" },
        ],
      };
    }
    case "claim_followup":
      return {
        ...base,
        title: "Did they respond to your claim?",
        tag: `claim-${ctx.purchaseId}`,
      };
  }
}

/** EC-PUSH-05: several reminders due in one run → one digest notification. */
export function digestMessage(
  messages: NotificationMessage[],
): NotificationMessage {
  const returns = messages.filter((m) => m.tag.startsWith("return-")).length;
  const title =
    returns === messages.length
      ? `${returns} return windows close soon`
      : `You have ${messages.length} reminders`;
  // "Airdopes 141: return closes tomorrow; Kettle: warranty ends in 7 days +2 more"
  const shown = messages.slice(0, 3).map((m) => {
    const what = m.body.split(" · ")[0] || "Purchase";
    const when = m.title
      .replace(/^Return window closes/, "return closes")
      .replace(/^Warranty ends/, "warranty ends")
      .replace(/^Please check this purchase$/, "needs a check")
      .replace(/^Did your order arrive\?$/, "arrived?")
      .replace(/^Was your return picked up\?$/, "picked up?")
      .replace(/^Did you get your (.*)refund\?$/, "$1refund received?");
    return `${what}: ${when}`;
  });
  const more = messages.length > 3 ? ` +${messages.length - 3} more` : "";
  return {
    title,
    body: shown.join("; ") + more,
    url: "/dashboard",
    tag: "digest",
    actions: [],
    purchaseId: null,
  };
}
