import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  purchaseItems,
  purchases,
  type EmailReviewReason,
} from "@/lib/db/schema";
import { diffDaysISO, type ISODate } from "@/lib/dates";
import {
  pickMatch,
  planMerge,
  type ExistingPurchase,
  type ReviewReason,
} from "@/lib/ingest/merge";
import type { ReturnProgress } from "@/lib/ingest/return-progress";
import { isSameStore } from "@/lib/ingest/store-match";
import type { ParsedOrder } from "@/lib/ingest/types";
import { applyReturnStep, paidValues } from "@/lib/purchases/journey";
import type { Tx } from "@/lib/db";
import type { PurchaseEventInput } from "@/lib/purchases/events";
import { recordEvents } from "@/lib/purchases/record-events";
import { recomputePurchase } from "@/lib/purchases/service";

export type StoreRef = { id: string; name: string } | null;

export type ApplyResult =
  | { outcome: "created" | "updated"; purchaseId: string; needsReview: boolean }
  | { outcome: "ignored"; reason: string }
  /** The user decides (Review): what we read, and the orders it might be. */
  | { outcome: "review"; reason: EmailReviewReason; candidates: string[] };

/** Store key per 6.4: store_id, or the normalized store name when unknown. */
function storeCondition(store: StoreRef, storeName: string) {
  return store
    ? eq(purchases.storeId, store.id)
    : and(
        isNull(purchases.storeId),
        sql`lower(${purchases.storeName}) = ${storeName.toLowerCase()}`,
      );
}

/**
 * The purchase this email belongs to: the same store's order with the same
 * number first; otherwise secondary signals (lib/ingest/merge.ts pickMatch),
 * which may find several, and then it's ambiguous.
 */
async function findExisting(
  tx: Tx,
  userId: string,
  store: StoreRef,
  storeName: string,
  fromDomain: string | null,
  order: ParsedOrder,
) {
  const base = and(
    eq(purchases.userId, userId),
    isNull(purchases.deletedAt),
    storeCondition(store, storeName),
  );
  const withItems = { items: true } as const;

  if (order.external_order_id) {
    const byId = await tx.query.purchases.findFirst({
      where: and(base, eq(purchases.externalOrderId, order.external_order_id)),
      with: withItems,
    });
    if (byId) return { kind: "match" as const, row: byId };

    // The same number under another spelling of the store ("Urbano Fashion"
    // / "urbanofashion.com"). Never the number alone: small shops all count
    // from #1001.
    const sameNumber = await tx.query.purchases.findMany({
      where: and(
        eq(purchases.userId, userId),
        isNull(purchases.deletedAt),
        eq(purchases.externalOrderId, order.external_order_id),
      ),
      with: withItems,
    });
    const fits = sameNumber.filter((p) =>
      isSameStore(p, { store, storeName, fromDomain }),
    );
    if (fits.length === 1) return { kind: "match" as const, row: fits[0] };
    if (fits.length)
      return { kind: "ambiguous" as const, ids: fits.map((p) => p.id) };
  }

  // Recent orders from this store (by order date for a re-sent confirmation,
  // by creation for status updates).
  const recent = await tx.query.purchases.findMany({
    where: and(
      base,
      order.order_date
        ? sql`(${purchases.orderDate} between (${order.order_date}::date - 1) and (${order.order_date}::date + 1) or ${purchases.createdAt} > now() - interval '120 days')`
        : sql`${purchases.createdAt} > now() - interval '120 days'`,
    ),
    with: withItems,
    orderBy: (p, { desc }) => desc(p.createdAt),
    limit: 25,
  });
  const result = pickMatch(order, recent, diffDaysISO);
  if (result.kind === "match") {
    return {
      kind: "match" as const,
      row: recent.find((r) => r.id === result.id)!,
    };
  }
  return result;
}

/** One of the user's purchases, chosen by them (never another user's). */
async function findTarget(tx: Tx, userId: string, purchaseId: string) {
  const row = await tx.query.purchases.findFirst({
    where: and(
      eq(purchases.id, purchaseId),
      eq(purchases.userId, userId),
      isNull(purchases.deletedAt),
    ),
    with: { items: true },
  });
  return row ? { kind: "match" as const, row } : { kind: "none" as const };
}

export async function applyOrder(
  db: Db,
  args: {
    userId: string;
    timeZone: string;
    store: StoreRef;
    storeName: string;
    /** The sender's domain, to recognise the store under another spelling. */
    fromDomain?: string | null;
    currencyFallback: string;
    order: ParsedOrder;
    emailDate: ISODate | null;
    today: ISODate;
    confidence: number;
    extraReasons: ReviewReason[];
    outForDelivery?: boolean;
    refundCompleted?: boolean;
    returnProgress?: ReturnProgress | null;
    /** Payment confirmation: update a match, never create (merge.ts). */
    matchOnly?: boolean;
    /** The user chose the order under Review: apply the email to it. */
    targetPurchaseId?: string;
    /** The email being applied, linked from the order's history. */
    inboundEmailId?: string | null;
  },
): Promise<ApplyResult> {
  return db.transaction(async (tx) => {
    const { order } = args;
    const fromEmail = (purchaseId: string) => ({
      purchaseId,
      source: "email" as const,
      occurredOn: args.emailDate ?? args.today,
      inboundEmailId: args.inboundEmailId ?? null,
    });
    const found = args.targetPurchaseId
      ? await findTarget(tx, args.userId, args.targetPurchaseId)
      : await findExisting(
          tx,
          args.userId,
          args.store,
          args.storeName,
          args.fromDomain ?? null,
          order,
        );
    if (found.kind === "none" && args.targetPurchaseId) {
      return { outcome: "ignored", reason: "purchase_not_found" };
    }
    if (found.kind === "ambiguous") {
      return {
        outcome: "review",
        reason: "ambiguous_order_match",
        candidates: found.ids,
      };
    }
    const existingRow = found.kind === "match" ? found.row : null;
    const existing: ExistingPurchase | null = existingRow
      ? {
          status: existingRow.status,
          shippingStatus: existingRow.shippingStatus,
          orderDate: existingRow.orderDate,
          orderDateEstimated: existingRow.orderDateEstimated,
          deliveryDate: existingRow.deliveryDate,
          deliveryDateEstimated: existingRow.deliveryDateEstimated,
          currency: existingRow.currency,
          totalAmount: existingRow.totalAmount,
          externalOrderId: existingRow.externalOrderId,
          returnWindowDays: existingRow.returnWindowDays,
          returnWindowSource: existingRow.returnWindowSource,
          userEditedFields: existingRow.userEditedFields,
          items: existingRow.items,
        }
      : null;

    const plan = planMerge(existing, order, {
      emailDate: args.emailDate,
      today: args.today,
      outForDelivery: args.outForDelivery,
      refundCompleted: args.refundCompleted,
      returnProgress: args.returnProgress,
      matchOnly: args.matchOnly,
    });
    if (plan.kind === "ignore")
      return { outcome: "ignored", reason: plan.reason };
    if (plan.kind === "review")
      return { outcome: "review", reason: plan.reason, candidates: [] };

    const itemRows = (purchaseId: string, items: ParsedOrder["items"]) =>
      items.map((i) => ({
        purchaseId,
        name: i.name,
        quantity: i.quantity,
        unitPrice: i.unit_price === null ? null : i.unit_price.toFixed(2),
        category: i.category,
        serialNumber: i.serial_number,
        warrantyMonths: i.warranty_months,
      }));

    let purchaseId: string;
    let reasons: string[] = [];
    if (plan.kind === "create") {
      const [row] = await tx
        .insert(purchases)
        .values({
          userId: args.userId,
          storeId: args.store?.id ?? null,
          storeName: args.storeName,
          source: "email",
          parseConfidence: args.confidence,
          orderDate: plan.fields.orderDate,
          orderDateEstimated: plan.fields.orderDateEstimated ?? false,
          shippingStatus: plan.fields.shippingStatus ?? "ordered",
          deliveryDate: plan.fields.deliveryDate,
          deliveryDateEstimated: plan.fields.deliveryDateEstimated,
          externalOrderId: plan.fields.externalOrderId ?? null,
          currency: plan.fields.currency ?? args.currencyFallback,
          totalAmount: plan.fields.totalAmount ?? null,
          returnWindowDays: plan.fields.returnWindowDays ?? null,
          returnWindowSource: plan.fields.returnWindowSource ?? null,
          nonReturnable: plan.fields.nonReturnable ?? false,
          // EC-ING-20: marketplace seller noted; its policy may differ.
          notes: order.seller_name
            ? `Sold by ${order.seller_name.slice(0, 100)}`
            : null,
        })
        .returning({ id: purchases.id });
      purchaseId = row.id;
      if (plan.items.length)
        await tx.insert(purchaseItems).values(itemRows(purchaseId, plan.items));
      reasons = [...plan.reviewReasons, ...args.extraReasons];
      await recordEvents(tx, args.userId, [
        { ...fromEmail(purchaseId), kind: "created" },
      ]);
    } else {
      purchaseId = existingRow!.id;
      if (Object.keys(plan.fields).length) {
        await tx
          .update(purchases)
          .set(plan.fields)
          .where(eq(purchases.id, purchaseId));
      }
      const history: PurchaseEventInput[] = [];
      if (plan.fields.shippingStatus) {
        history.push({
          ...fromEmail(purchaseId),
          kind: "fulfillment",
          before: existingRow!.shippingStatus,
          after: plan.fields.shippingStatus,
        });
      }
      if (
        plan.fields.deliveryDate &&
        plan.fields.deliveryDateEstimated === false
      ) {
        history.push({
          ...fromEmail(purchaseId),
          kind: "delivered",
          occurredOn: plan.fields.deliveryDate,
          after: plan.fields.deliveryDate,
        });
      }
      if (plan.addItems.length) {
        await tx
          .insert(purchaseItems)
          .values(itemRows(purchaseId, plan.addItems));
      }
      // Cancel / return / refund emails: walk each item along its journey.
      const on = args.emailDate ?? args.today;
      const shares = paidValues(existingRow!.items, existingRow!.totalAmount);
      const paidOf = new Map(
        existingRow!.items.map((i, n) => [i.id, shares[n]]),
      );
      for (const change of plan.itemSteps) {
        let item = change.id
          ? existingRow!.items.find((i) => i.id === change.id)
          : undefined;
        if (!change.id) {
          // No item names yet: one item stands for the whole order.
          [item] = await tx
            .insert(purchaseItems)
            .values({
              purchaseId,
              name: `Order from ${existingRow!.storeName}`.slice(0, 200),
              quantity: 1,
              unitPrice: existingRow!.totalAmount,
            })
            .returning();
        }
        if (!item) continue;
        let current = { ...item, paidValue: paidOf.get(item.id) ?? null };
        let patch: Partial<typeof item> = {};
        for (const step of change.steps) {
          const res = applyReturnStep(current, {
            step,
            on: step === "pickup_scheduled" ? (plan.pickupOn ?? on) : on,
            amount: plan.refundAmount ?? null,
          });
          if (!res.ok) continue; // e.g. a late email for a step already passed
          history.push({
            ...fromEmail(purchaseId),
            itemId: item.id,
            kind: "return",
            before: current.returnStage ?? current.itemStatus,
            after: step,
          });
          patch = { ...patch, ...res.fields };
          current = { ...current, ...res.fields };
        }
        if (Object.keys(patch).length) {
          await tx
            .update(purchaseItems)
            .set(patch)
            .where(
              and(
                eq(purchaseItems.id, item.id),
                eq(purchaseItems.purchaseId, purchaseId),
              ),
            );
        }
      }
      await recordEvents(tx, args.userId, history);
      // EC-PUSH-06: recomputePurchase below regenerates reminders for the new status.
    }

    const result = await recomputePurchase(tx, purchaseId, args.timeZone, {
      addReasons: reasons,
    });
    const after = await tx.query.purchases.findFirst({
      where: eq(purchases.id, purchaseId),
      columns: { needsReview: true },
    });
    return {
      outcome: plan.kind === "create" ? "created" : "updated",
      purchaseId,
      needsReview: after?.needsReview ?? result?.needsReview ?? false,
    };
  });
}
