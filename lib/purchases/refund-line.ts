import { formatISODate, type ISODate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { JourneyItem } from "@/lib/purchases/journey";

/**
 * The one-line refund status under an item, for every stage of a refund:
 * waiting for pickup, waiting for the store, expected (or late), received,
 * or no refund due because the return was rejected or called off.
 */
export function refundLine(
  item: Pick<
    JourneyItem,
    | "itemStatus"
    | "returnStage"
    | "refundAmount"
    | "refundExpectedBy"
    | "refundReceivedOn"
  >,
  opts: { amount: string | null; currency: string | null; today: ISODate },
): string {
  const money = formatMoney(opts.amount, opts.currency);
  const refund = money ? `Refund of ${money}` : "Refund";

  switch (item.returnStage) {
    case "refunded":
      return `${refund} received${
        item.refundReceivedOn
          ? ` on ${formatISODate(item.refundReceivedOn)}`
          : ""
      }.`;
    case "rejected":
      return "Return rejected by the store. No refund is due.";
    case "cancelled":
      return "Return cancelled. No refund is due.";
  }
  if (item.refundExpectedBy) {
    return item.refundExpectedBy < opts.today
      ? `${refund} was expected by ${formatISODate(item.refundExpectedBy)}. It's late: contact the store if it doesn't arrive.`
      : `${refund} expected by ${formatISODate(item.refundExpectedBy)}.`;
  }
  // No date yet: before pickup, the refund waits for it; after, for the store.
  return item.returnStage === "requested" ||
    item.returnStage === "pickup_scheduled"
    ? `${refund} once the item is picked up.`
    : `${refund} once the store starts it.`;
}
