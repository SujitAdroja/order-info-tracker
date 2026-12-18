import { addMonthsISO, diffDaysISO, type ISODate } from "@/lib/dates";
import type { ItemStatus } from "@/lib/deadlines/compute";
import { tabsFor, type BucketablePurchase } from "@/lib/purchases/buckets";
import type {
  Category,
  ReturnStage,
  ReturnType,
} from "@/lib/purchases/constants";
import {
  defaultRefund,
  itemValue,
  paidValues,
  pendingRefund,
  returnInProgress,
} from "@/lib/purchases/journey";

/**
 * The numbers behind /analytics. Pure, so the money rules are unit-tested:
 *
 * - An order counts in the month it was placed, and so do its refunds:
 *   ordered − refunded = spent, for every month, store and total.
 * - Cancelled items aren't counted as ordered, nor are their refunds
 *   (the money only passed through). A refund still owed for one does count
 *   as due.
 * - Currencies are never converted or added together: one at a time.
 * - An order with no amount can't be counted; the page says how many.
 */

export type AnalyticsItem = {
  name: string;
  category: Category | null;
  quantity: number;
  unitPrice: string | null;
  itemStatus: ItemStatus;
  returnType: ReturnType | null;
  returnStage: ReturnStage | null;
  returnRequestedOn: ISODate | null;
  refundAmount: string | null;
  refundExpectedBy: ISODate | null;
  refundReceivedOn: ISODate | null;
};

export type AnalyticsPurchase = Omit<
  BucketablePurchase,
  "returnsInProgress" | "refundExpectedBy"
> & {
  id: string;
  storeName: string;
  /** The email's date standing in for the order's (kept out of averages). */
  orderDateEstimated: boolean;
  currency: string | null;
  totalAmount: string | null;
  items: AnalyticsItem[];
};

export const PERIODS = ["1m", "3m", "6m", "12m", "all"] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = "12m";
const PERIOD_MONTHS: Record<Exclude<Period, "all">, number> = {
  "1m": 1,
  "3m": 3,
  "6m": 6,
  "12m": 12,
};

/** More months than this are drawn as years. */
const MAX_MONTH_BARS = 24;
const TOP_STORES = 6;
const TOP_ORDERS = 5;

export type Money = { ordered: number; refunded: number; spent: number };
export type TimeBar = Money & { key: string; unit: "month" | "year" };
export type StoreRow = Money & { name: string; orders: number };
export type CategoryRow = { category: Category | null; spent: number };

export type Analytics = {
  totals: Money & {
    orders: number;
    /** Orders whose amount is known: what the money and average cover. */
    pricedOrders: number;
    averageOrder: number | null;
  };
  /**
   * This month only: spent by the same day last month, so a month that has
   * just begun isn't compared with a whole one. Null with nothing to compare.
   */
  lastMonthSpent: number | null;
  /** Orders left out of the money because no amount is known. */
  unpricedOrders: number;
  cancelledOrders: number;
  bars: TimeBar[];
  stores: StoreRow[];
  /** Stores beyond the top ones, added together. */
  otherStores: (Money & { stores: number; orders: number }) | null;
  /** Empty when no item has a category. */
  categories: CategoryRow[];
  biggest: {
    id: string;
    title: string;
    storeName: string;
    orderDate: ISODate;
    value: number;
  }[];
  returns: {
    /** Items in orders that weren't cancelled. */
    items: number;
    /** Sent back for a refund, finished or on the way. */
    returned: number;
    replaced: number;
    rate: number | null;
    /** Average days from asking for the return to the money arriving. */
    refundDays: number | null;
    refundsTimed: number;
  };
  delivery: { days: number | null; orders: number };
};

/** Money that needs attention today, whatever period is shown. */
export type RightNow = {
  refundDue: number;
  refundsDue: number;
  refundsLate: number;
  returnable: number;
  returnableOrders: number;
};

const round = (n: number) => Math.round(n * 100) / 100;
const average = (ns: number[]) =>
  ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null;

/** Currencies in use, most orders first; `fallback` stands in for unknown. */
export function currenciesIn(
  purchases: Pick<AnalyticsPurchase, "currency">[],
  fallback: string,
): string[] {
  const counts = new Map<string, number>();
  for (const p of purchases) {
    const c = p.currency ?? fallback;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([c]) => c);
}

/** The first day counted, or null for all time. Whole calendar months. */
export function periodStart(period: Period, today: ISODate): ISODate | null {
  if (period === "all") return null;
  return addMonthsISO(`${today.slice(0, 7)}-01`, 1 - PERIOD_MONTHS[period]);
}

/** Each item's share of the price paid, or its list price. */
function itemValues(p: AnalyticsPurchase): (number | null)[] {
  const paid = paidValues(p.items, p.totalAmount);
  return p.items.map((i, n) => {
    const v = paid[n] ?? itemValue(i);
    return v === null ? null : Number(v);
  });
}

function isCancelled(p: AnalyticsPurchase): boolean {
  return (
    p.status === "cancelled" ||
    (p.items.length > 0 && p.items.every((i) => i.itemStatus === "cancelled"))
  );
}

/** What an order cost and gave back, without its cancelled items. */
function orderMoney(p: AnalyticsPurchase): Money | null {
  const values = itemValues(p);
  const total = Number(p.totalAmount ?? 0);
  const gross =
    total > 0
      ? total
      : values.length && values.every((v) => v !== null)
        ? values.reduce<number>((a, v) => a + v!, 0)
        : null;
  if (gross === null || gross <= 0) return null;
  let ordered = gross;
  let refunded = 0;
  p.items.forEach((item, n) => {
    if (item.itemStatus === "cancelled") {
      ordered -= values[n] ?? 0;
    } else if (item.returnStage === "refunded") {
      refunded += Number(item.refundAmount ?? values[n] ?? 0);
    }
  });
  ordered = round(Math.max(0, ordered));
  refunded = round(Math.min(refunded, ordered));
  return { ordered, refunded, spent: round(ordered - refunded) };
}

function add(a: Money, b: Money) {
  a.ordered = round(a.ordered + b.ordered);
  a.refunded = round(a.refunded + b.refunded);
  a.spent = round(a.spent + b.spent);
}
const zero = (): Money => ({ ordered: 0, refunded: 0, spent: 0 });

function titleOf(p: AnalyticsPurchase): string {
  if (!p.items.length) return `Order from ${p.storeName}`;
  return p.items.length > 1
    ? `${p.items[0].name} + ${p.items.length - 1} more`
    : p.items[0].name;
}

/** Every month from `first` to `last` ("2026-03"), so gaps show as gaps. */
function monthsBetween(first: string, last: string): string[] {
  const months: string[] = [];
  for (let m = first; m <= last;) {
    months.push(m);
    m = addMonthsISO(`${m}-01`, 1).slice(0, 7);
  }
  return months;
}

function spentLastMonth(
  purchases: AnalyticsPurchase[],
  today: ISODate,
): number | null {
  const sameDay = addMonthsISO(today, -1);
  const from = `${sameDay.slice(0, 7)}-01`;
  const spent = purchases
    .filter((p) => p.orderDate >= from && p.orderDate <= sameDay)
    .filter((p) => !isCancelled(p))
    .map((p) => orderMoney(p)?.spent)
    .filter((n) => n !== undefined);
  return spent.length ? round(spent.reduce((a, b) => a + b, 0)) : null;
}

/** `purchases`: one currency's orders, not deleted. */
export function computeAnalytics(
  purchases: AnalyticsPurchase[],
  period: Period,
  today: ISODate,
): Analytics {
  const start = periodStart(period, today);
  const inPeriod = purchases.filter((p) => !start || p.orderDate >= start);
  const live = inPeriod.filter((p) => !isCancelled(p));
  const priced = live
    .map((p) => ({ p, money: orderMoney(p) }))
    .filter((x): x is { p: AnalyticsPurchase; money: Money } => !!x.money);

  const totals = zero();
  const byMonth = new Map<string, Money>();
  const byStore = new Map<string, StoreRow>();
  const byCategory = new Map<Category | null, number>();
  for (const { p, money } of priced) {
    add(totals, money);
    const month = p.orderDate.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, zero());
    add(byMonth.get(month)!, money);

    const key = p.storeName.trim().toLowerCase();
    const store = byStore.get(key) ?? {
      name: p.storeName.trim(),
      orders: 0,
      ...zero(),
    };
    store.orders++;
    add(store, money);
    byStore.set(key, store);

    // Split the order's spending over its items; what can't be split
    // (an item without a price) stays uncategorised.
    const values = itemValues(p);
    let left = money.spent;
    p.items.forEach((item, n) => {
      const value = values[n];
      if (value === null || item.itemStatus === "cancelled") return;
      const back =
        item.returnStage === "refunded"
          ? Number(item.refundAmount ?? value)
          : 0;
      const spent = Math.min(left, Math.max(0, value - back));
      left = round(left - spent);
      byCategory.set(
        item.category,
        round((byCategory.get(item.category) ?? 0) + spent),
      );
    });
    if (left > 0)
      byCategory.set(null, round((byCategory.get(null) ?? 0) + left));
  }

  // Time bars: every month of the period, or years for a long history.
  const firstMonth =
    start?.slice(0, 7) ?? [...byMonth.keys()].sort()[0] ?? today.slice(0, 7);
  const lastMonth = [today.slice(0, 7), ...byMonth.keys()].sort().at(-1)!;
  const months = monthsBetween(firstMonth, lastMonth);
  const unit = months.length > MAX_MONTH_BARS ? "year" : "month";
  const bars: TimeBar[] = [];
  for (const m of months) {
    const key = unit === "year" ? m.slice(0, 4) : m;
    if (bars.at(-1)?.key !== key) bars.push({ key, unit, ...zero() });
    const money = byMonth.get(m);
    if (money) add(bars.at(-1)!, money);
  }

  const stores = [...byStore.values()].sort(
    (a, b) => b.spent - a.spent || b.orders - a.orders,
  );
  // "1 other store" would take the same room as naming it.
  const cut = stores.length > TOP_STORES + 1 ? TOP_STORES : stores.length;
  const rest = stores.slice(cut);
  const otherStores = rest.length
    ? rest.reduce(
        (sum, s) => {
          add(sum, s);
          sum.orders += s.orders;
          return sum;
        },
        { ...zero(), stores: rest.length, orders: 0 },
      )
    : null;

  const categories = [...byCategory.keys()].some((c) => c !== null)
    ? [...byCategory]
        .map(([category, spent]) => ({ category, spent }))
        .filter((c) => c.spent > 0)
        .sort((a, b) =>
          // "No category" last, whatever its size.
          a.category === null
            ? 1
            : b.category === null
              ? -1
              : b.spent - a.spent,
        )
    : [];

  const items = live
    .flatMap((p) => p.items)
    .filter((i) => i.itemStatus !== "cancelled");
  const returned = items.filter(
    (i) =>
      i.itemStatus === "returned" ||
      (i.returnType === "refund" &&
        (returnInProgress(i) || i.returnStage === "refunded")),
  ).length;
  const refundDays = items
    .filter(
      (i) =>
        i.returnStage === "refunded" &&
        i.returnRequestedOn &&
        i.refundReceivedOn,
    )
    .map((i) => diffDaysISO(i.refundReceivedOn!, i.returnRequestedOn!))
    .filter((d) => d >= 0);
  const deliveryDays = live
    .filter(
      (p) =>
        p.deliveryDate &&
        !p.deliveryDateEstimated &&
        !p.orderDateEstimated &&
        p.deliveryDate <= today,
    )
    .map((p) => diffDaysISO(p.deliveryDate!, p.orderDate))
    .filter((d) => d >= 0);

  return {
    totals: {
      ...totals,
      orders: live.length,
      pricedOrders: priced.length,
      averageOrder: priced.length
        ? round(totals.ordered / priced.length)
        : null,
    },
    lastMonthSpent: period === "1m" ? spentLastMonth(purchases, today) : null,
    unpricedOrders: live.length - priced.length,
    cancelledOrders: inPeriod.length - live.length,
    bars,
    stores: stores.slice(0, cut),
    otherStores,
    categories,
    biggest: priced
      .map(({ p, money }) => ({
        id: p.id,
        title: titleOf(p),
        storeName: p.storeName,
        orderDate: p.orderDate,
        value: money.ordered,
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, TOP_ORDERS),
    returns: {
      items: items.length,
      returned,
      replaced: items.filter((i) => i.returnStage === "replaced").length,
      rate: items.length ? returned / items.length : null,
      refundDays: average(refundDays),
      refundsTimed: refundDays.length,
    },
    delivery: { days: average(deliveryDays), orders: deliveryDays.length },
  };
}

/** Refunds owed and what could still go back (the dashboard's own rules). */
export function computeRightNow(
  purchases: AnalyticsPurchase[],
  today: ISODate,
): RightNow {
  const now: RightNow = {
    refundDue: 0,
    refundsDue: 0,
    refundsLate: 0,
    returnable: 0,
    returnableOrders: 0,
  };
  for (const p of purchases) {
    const paid = paidValues(p.items, p.totalAmount);
    p.items.forEach((item, n) => {
      const due = pendingRefund({ ...item, paidValue: paid[n] });
      if (due === null) return;
      now.refundDue = round(now.refundDue + due);
      now.refundsDue++;
      if (
        item.returnStage === "refund_started" &&
        item.refundExpectedBy &&
        item.refundExpectedBy < today
      )
        now.refundsLate++;
    });
    const underWay = p.items.filter((i) => returnInProgress(i)).length;
    if (
      tabsFor({ ...p, returnsInProgress: underWay }, today).includes(
        "delivered",
      )
    ) {
      const open = p.items
        .map((i, n) => ({ ...i, paidValue: paid[n] }))
        .filter((i) => i.itemStatus === "active" && !returnInProgress(i));
      const value = p.items.length
        ? open.reduce((a, i) => a + Number(defaultRefund(i) ?? 0), 0)
        : Number(p.totalAmount ?? 0);
      if (p.items.length && !open.length) continue;
      now.returnable = round(now.returnable + value);
      now.returnableOrders++;
    }
  }
  return now;
}
