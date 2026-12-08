import { z } from "zod";
import { CATEGORIES } from "@/lib/purchases/constants";
import {
  parsedOrderSchema,
  type EmailType,
  type ParsedOrder,
} from "@/lib/ingest/types";

/**
 * Phase 7 (docs/AI_EMAIL_UNDERSTANDING_PLAN.md §3–4): what any AI provider
 * returns for one email. The model-facing schema is deliberately plain (no
 * ranges, patterns or lengths) so every provider's structured output can
 * follow it; the real rules are applied afterwards by `toUnderstanding`.
 * It wraps the existing ParsedOrder rather than replacing it: the merge
 * engine still only ever sees ParsedOrder.
 */

export const EMAIL_CATEGORIES = [
  "ORDER_CONFIRMATION",
  "PAYMENT_CONFIRMATION",
  "SHIPPING_UPDATE",
  "DELIVERY_UPDATE",
  "RETURN_UPDATE",
  "REFUND_UPDATE",
  "CANCELLATION_UPDATE",
  "INVOICE_OR_RECEIPT",
  "PROMOTIONAL",
  "UNRELATED",
  "UNCERTAIN",
] as const;
export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

export const SHIPMENT_STATUSES = [
  "ORDERED",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;
export const RETURN_STATUSES = [
  "REQUESTED",
  "PICKUP_SCHEDULED",
  "PICKED_UP",
  "RECEIVED",
  "REJECTED",
] as const;
export const REFUND_STATUSES = ["INITIATED", "COMPLETED"] as const;

const aiItemSchema = z.object({
  name: z.string(),
  quantity: z.number(),
  unit_price: z.number().nullable(),
  category: z.enum(CATEGORIES),
  serial_number: z.string().nullable(),
  warranty_months: z.number().nullable(),
  non_returnable: z.boolean(),
});

const aiOrderSchema = z.object({
  order_number: z.string().nullable(),
  order_date: z.string().nullable(),
  currency: z.string().nullable(),
  total_amount: z.number().nullable(),
  items: z.array(aiItemSchema),
  return_window_days_stated: z.number().nullable(),
  seller_name: z.string().nullable(),
  shipment: z.object({
    status: z.enum(SHIPMENT_STATUSES).nullable(),
    carrier: z.string().nullable(),
    tracking_number: z.string().nullable(),
    estimated_delivery: z.string().nullable(),
    delivered_on: z.string().nullable(),
  }),
  return: z.object({ status: z.enum(RETURN_STATUSES).nullable() }),
  refund: z.object({
    status: z.enum(REFUND_STATUSES).nullable(),
    amount: z.number().nullable(),
  }),
});

/** The response every provider must produce (model-facing). */
export const emailUnderstandingSchema = z.object({
  classification: z.object({
    category: z.enum(EMAIL_CATEGORIES),
    is_order_related: z.boolean(),
    confidence: z.number(),
  }),
  merchant: z.object({
    name: z.string().nullable(),
    domain: z.string().nullable(),
  }),
  orders: z.array(aiOrderSchema),
  extraction: z.object({
    missing_fields: z.array(z.string()),
    requires_review: z.boolean(),
  }),
});
export type EmailUnderstandingOutput = z.infer<typeof emailUnderstandingSchema>;

/** JSON Schema for providers that take one (NVIDIA's response_format). */
export function emailUnderstandingJsonSchema(): Record<string, unknown> {
  // Without "$schema": some OpenAI-compatible servers reject the key.
  const schema = z.toJSONSchema(emailUnderstandingSchema, {
    target: "draft-7",
  }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

/** Plan §3: AI category → the email type the rest of the app stores. */
export const CATEGORY_EMAIL_TYPE: Record<EmailCategory, EmailType | null> = {
  ORDER_CONFIRMATION: "order_confirmation",
  PAYMENT_CONFIRMATION: "invoice",
  SHIPPING_UPDATE: "shipped",
  DELIVERY_UPDATE: "delivered",
  RETURN_UPDATE: "return_initiated",
  REFUND_UPDATE: "refund",
  CANCELLATION_UPDATE: "cancelled",
  INVOICE_OR_RECEIPT: "invoice",
  PROMOTIONAL: "other",
  UNRELATED: "other",
  // The rules' classification stands (the router decides; plan §3).
  UNCERTAIN: null,
};

/** One order as the merge engine needs it, plus what only the AI can say. */
export type UnderstoodOrder = {
  order: ParsedOrder;
  /** The AI said the parcel is out for delivery (feeds applyOrder). */
  outForDelivery: boolean;
  /** The AI said the refund has been paid (feeds applyOrder). */
  refundCompleted: boolean;
};

export type EmailUnderstanding = {
  category: EmailCategory;
  isOrderRelated: boolean;
  confidence: number;
  merchantName: string | null;
  orders: UnderstoodOrder[];
  missingFields: string[];
  requiresReview: boolean;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string | null): s is string {
  if (!s || !ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const date = (s: string | null) => (isRealDate(s) ? s : null);
const money = (n: number | null) =>
  n !== null && Number.isFinite(n) && n >= 0 ? n : null;
const intIn = (n: number | null, min: number, max: number) =>
  n !== null && Number.isInteger(n) && n >= min && n <= max ? n : null;
const text = (s: string | null, max: number) => {
  const t = s?.trim();
  return t ? t.slice(0, max) : null;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
  list.includes(v as T) ? (v as T) : null;

/**
 * Small, safe repairs to per-item and status details before the strict check
 * (7D: without schema-constrained decoding, models slip on these): an item
 * without a name is dropped, a missing "non-returnable" means returnable, an
 * unknown item category is "other", an unknown or missing status is "not
 * stated". The classification itself is never repaired: a wrong category or
 * a broken shape still fails.
 */
export function repairOutput(output: unknown): unknown {
  if (!isObj(output) || !Array.isArray(output.orders)) return output;
  const orders = output.orders.map((o: unknown) => {
    if (!isObj(o)) return o;
    const items = Array.isArray(o.items)
      ? o.items
          .filter(
            (i: unknown) =>
              isObj(i) && typeof i.name === "string" && i.name.trim() !== "",
          )
          .map((i: Obj) => ({
            ...i,
            quantity: typeof i.quantity === "number" ? i.quantity : 1,
            category: oneOf(CATEGORIES, i.category) ?? "other",
            non_returnable: i.non_returnable === true,
          }))
      : o.items;
    const shipment = isObj(o.shipment) ? o.shipment : {};
    return {
      ...o,
      items,
      shipment: {
        carrier: null,
        tracking_number: null,
        estimated_delivery: null,
        delivered_on: null,
        ...shipment,
        status: oneOf(SHIPMENT_STATUSES, shipment.status),
      },
      return: {
        status: oneOf(
          RETURN_STATUSES,
          isObj(o.return) ? o.return.status : null,
        ),
      },
      refund: {
        amount: null,
        ...(isObj(o.refund) ? o.refund : {}),
        status: oneOf(
          REFUND_STATUSES,
          isObj(o.refund) ? o.refund.status : null,
        ),
      },
    };
  });
  return { ...output, orders };
}

/**
 * Validates provider output and turns it into ParsedOrders. Returns null when
 * the shape is wrong (unknown category, missing key, wrong type): the caller
 * retries once, then gives up. Within a valid shape, bad values (impossible
 * dates, odd currencies, negative amounts) become null instead of failing
 * the whole email: never guessed, never invented.
 */
export function toUnderstanding(output: unknown): EmailUnderstanding | null {
  const parsed = emailUnderstandingSchema.safeParse(repairOutput(output));
  if (!parsed.success) return null;
  const { classification, merchant, orders, extraction } = parsed.data;
  const confidence = Number.isFinite(classification.confidence)
    ? Math.max(0, Math.min(1, classification.confidence))
    : 0;
  const emailType = CATEGORY_EMAIL_TYPE[classification.category] ?? "other";

  const understood: UnderstoodOrder[] = [];
  for (const o of orders) {
    const currency = o.currency?.trim().toUpperCase() ?? null;
    const candidate: ParsedOrder = {
      email_type: emailType,
      store_name: text(merchant.name, 100),
      external_order_id: text(o.order_number, 100),
      order_date: date(o.order_date),
      delivery_date: date(o.shipment.delivered_on),
      expected_delivery_date: date(o.shipment.estimated_delivery),
      currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
      total_amount: money(o.total_amount),
      items: o.items
        .filter((i) => i.name.trim().length > 0)
        .map((i) => ({
          name: i.name.trim().slice(0, 200),
          quantity: intIn(i.quantity, 1, 999) ?? 1,
          unit_price: money(i.unit_price),
          category: i.category,
          serial_number: text(i.serial_number, 100),
          warranty_months: intIn(i.warranty_months, 0, 240),
          non_returnable: i.non_returnable,
        })),
      return_window_days_stated: intIn(o.return_window_days_stated, 0, 365),
      seller_name: text(o.seller_name, 100),
      confidence,
    };
    const valid = parsedOrderSchema.safeParse(candidate);
    if (!valid.success) continue;
    understood.push({
      order: valid.data,
      outForDelivery: o.shipment.status === "OUT_FOR_DELIVERY",
      refundCompleted: o.refund.status === "COMPLETED",
    });
  }

  return {
    category: classification.category,
    isOrderRelated: classification.is_order_related,
    confidence,
    merchantName: text(merchant.name, 100),
    orders: understood,
    missingFields: extraction.missing_fields.slice(0, 20),
    requiresReview: extraction.requires_review,
  };
}
