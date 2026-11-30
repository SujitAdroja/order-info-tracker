/** Item categories (Section 6.3 schema + `digital` for EC-ING-25). */
export const CATEGORIES = [
  "electronics",
  "appliance",
  "fashion",
  "home",
  "beauty",
  "grocery",
  "digital",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  electronics: "Electronics",
  appliance: "Appliance",
  fashion: "Fashion",
  home: "Home",
  beauty: "Beauty",
  grocery: "Grocery",
  digital: "Digital / subscription",
  other: "Other",
};

/** Section 8: warranty default by category when nothing else is known. */
export const WARRANTY_DEFAULT_MONTHS: Partial<Record<Category, number>> = {
  electronics: 12,
  appliance: 12,
};

/** EC-ING-25: digital purchases are non-returnable unless a window is stated. */
export const NON_RETURNABLE_CATEGORIES: ReadonlySet<string> = new Set([
  "digital",
]);

export const RETURN_WINDOW_SOURCES = [
  "user",
  "email",
  "category",
  "store",
  // Nothing known: DEFAULT_RETURN_DAYS, shown as an estimate.
  "default",
] as const;

/** Used when no window is known: the shortest common window in India. */
export const DEFAULT_RETURN_DAYS = 7;

/**
 * An item's return journey after delivery (or its refund after a
 * cancellation). Refund: requested → pickup_scheduled → picked_up →
 * refund_started → refunded. Replacement: requested → pickup_scheduled →
 * picked_up → replacement_shipped → replaced. A cancelled item's refund goes
 * straight to refund_started.
 */
export const RETURN_TYPES = ["refund", "replacement"] as const;
export type ReturnType = (typeof RETURN_TYPES)[number];

export const RETURN_STAGES = [
  "requested",
  "pickup_scheduled",
  "picked_up",
  "refund_started",
  "refunded",
  "replacement_shipped",
  "replaced",
  /** The store refused the return; the item is back with the user. */
  "rejected",
  /** The user called the return off before the item left. */
  "cancelled",
] as const;
export type ReturnStage = (typeof RETURN_STAGES)[number];
export type ReturnWindowSource = (typeof RETURN_WINDOW_SOURCES)[number];

export const CURRENCIES = [
  "INR",
  "USD",
  "EUR",
  "GBP",
  "AED",
  "SGD",
  "AUD",
  "CAD",
  "JPY",
] as const;

/** Section 6.2 step 7 sanity bounds, reused for manual entry. */
export const MAX_PURCHASE_AGE_YEARS = 5;
export const MAX_RETURN_WINDOW_DAYS = 365;
export const MAX_WARRANTY_MONTHS = 240;
export const MAX_ITEMS_PER_PURCHASE = 20;

/**
 * Order tracking (before delivery). "Delivered" isn't stored here: it's a
 * purchase with an actual (not estimated) delivery date.
 */
export const SHIPPING_STATUSES = [
  "ordered",
  "shipped",
  "out_for_delivery",
] as const;
export type ShippingStatus = (typeof SHIPPING_STATUSES)[number];
