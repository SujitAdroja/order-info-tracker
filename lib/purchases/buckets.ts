import type { ISODate } from "@/lib/dates";
import {
  expectedDelivery,
  isOnTheWay,
  type StageInput,
} from "@/lib/purchases/order-stage";
import type { PurchaseStatus } from "@/lib/purchases/status";

/**
 * Dashboard tabs follow the order's journey: on the way → delivered (return
 * window open) → returns & refunds under way → history. A purchase can be in
 * two at once (e.g. one item returned, the other still returnable).
 */
export const DASHBOARD_TABS = [
  "orders",
  "delivered",
  "returns",
  "history",
] as const;
export type DashboardTab = (typeof DASHBOARD_TABS)[number];

export const DASHBOARD_TAB_LABELS: Record<DashboardTab, string> = {
  orders: "On the way",
  delivered: "Delivered",
  returns: "Returns & refunds",
  history: "History",
};

export type BucketablePurchase = StageInput & {
  status: PurchaseStatus;
  orderDate: ISODate;
  returnDeadline: ISODate | null;
  returnsInProgress: number;
  refundExpectedBy?: ISODate | null;
};

/**
 * Which tabs a purchase appears in. Uses `today` rather than the persisted
 * `expired` flag, so the dashboard is right before the daily job runs.
 */
export function tabsFor(p: BucketablePurchase, today: ISODate): DashboardTab[] {
  const tabs: DashboardTab[] = [];
  if (isOnTheWay(p, today)) {
    tabs.push("orders");
  } else if (
    (p.status === "active" || p.status === "expired") &&
    p.returnDeadline &&
    p.returnDeadline >= today
  ) {
    tabs.push("delivered");
  }
  if (p.returnsInProgress > 0) tabs.push("returns");
  if (tabs.length === 0) tabs.push("history");
  return tabs;
}

export function bucketPurchases<T extends BucketablePurchase>(
  purchases: T[],
  today: ISODate,
): Record<DashboardTab, T[]> {
  const buckets: Record<DashboardTab, T[]> = {
    orders: [],
    delivered: [],
    returns: [],
    history: [],
  };
  for (const p of purchases) {
    for (const tab of tabsFor(p, today)) buckets[tab].push(p);
  }
  // Soonest expected arrival first; unknown dates after, newest order first.
  buckets.orders.sort((a, b) => {
    const ea = expectedDelivery(a);
    const eb = expectedDelivery(b);
    if (ea && eb && ea !== eb) return ea.localeCompare(eb);
    if (ea && !eb) return -1;
    if (!ea && eb) return 1;
    return b.orderDate.localeCompare(a.orderDate);
  });
  // Return window closing soonest first.
  buckets.delivered.sort((a, b) =>
    a.returnDeadline!.localeCompare(b.returnDeadline!),
  );
  // Refunds expected soonest first; the rest by newest order.
  buckets.returns.sort((a, b) => {
    const ra = a.refundExpectedBy ?? null;
    const rb = b.refundExpectedBy ?? null;
    if (ra && rb && ra !== rb) return ra.localeCompare(rb);
    if (ra && !rb) return -1;
    if (!ra && rb) return 1;
    return b.orderDate.localeCompare(a.orderDate);
  });
  return buckets;
}
