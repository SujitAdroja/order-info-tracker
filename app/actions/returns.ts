"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { RETURN_STEPS } from "@/lib/purchases/journey";
import { advanceItems, postponeDelivery } from "@/lib/purchases/service";
import { getCurrentUser } from "@/lib/session";

export type JourneyResult = { ok: true } | { ok: false; error: string };

const schema = z.object({
  purchaseId: z.uuid(),
  /** null = every item the step fits (whole-order buttons). */
  itemIds: z.array(z.uuid()).max(50).nullable(),
  step: z.enum(RETURN_STEPS),
  on: z.iso.date().nullable().optional(),
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,10}(\.\d{1,2})?$/, "Enter an amount like 499 or 499.50")
    .nullable()
    .optional(),
});

/** Return / refund / replacement buttons on the purchase page. */
export async function advanceItemsAction(
  input: unknown,
): Promise<JourneyResult> {
  const user = await getCurrentUser();
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues.find((i) => i.path[0] === "amount")?.message ??
        "Please check the details and try again.",
    };
  }
  const res = await advanceItems(user, parsed.data.purchaseId, {
    itemIds: parsed.data.itemIds,
    step: parsed.data.step,
    on: parsed.data.on ?? null,
    amount: parsed.data.amount ?? null,
  });
  if (res.ok) refresh();
  return res;
}

/** "Not yet" on a late order: expect it in 2 days and ask again then. */
export async function postponeDeliveryAction(
  purchaseId: unknown,
): Promise<JourneyResult> {
  const user = await getCurrentUser();
  const id = z.uuid().safeParse(purchaseId);
  if (!id.success) return { ok: false, error: "Purchase not found." };
  const ok = await postponeDelivery(user, id.data);
  if (ok) refresh();
  return ok ? { ok: true } : { ok: false, error: "Purchase not found." };
}
