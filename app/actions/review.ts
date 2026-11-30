"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { z } from "zod";
import {
  attachReviewEmail,
  createFromReviewEmail,
  ignoreReviewEmail,
} from "@/lib/ingest/review";
import { purchaseInputSchema, toFieldErrors } from "@/lib/purchases/input";
import { getCurrentUser } from "@/lib/session";
import type { SavePurchaseResult } from "@/app/actions/purchases";

export type ReviewResult = { ok: true } | { ok: false; error: string };

const id = z.uuid();

/** Review → "It's this order": apply the email to the chosen purchase. */
export async function attachEmailAction(
  emailId: string,
  purchaseId: string,
): Promise<ReviewResult> {
  const user = await getCurrentUser();
  if (!id.safeParse(emailId).success || !id.safeParse(purchaseId).success) {
    return { ok: false, error: "Please pick an order." };
  }
  const res = await attachReviewEmail(user, emailId, purchaseId);
  if (!res.ok) return res;
  refresh();
  return { ok: true };
}

/** Review → "Ignore": drop the email and what we read from it. */
export async function ignoreEmailAction(
  emailId: string,
): Promise<ReviewResult> {
  const user = await getCurrentUser();
  if (!id.safeParse(emailId).success) {
    return { ok: false, error: "Email not found." };
  }
  const res = await ignoreReviewEmail(user, emailId);
  if (res.ok) refresh();
  return res.ok ? { ok: true } : res;
}

/** Review → "Add as new order": save the checked form, then open it. */
export async function createFromEmailAction(
  emailId: string,
  payload: unknown,
): Promise<SavePurchaseResult> {
  const user = await getCurrentUser();
  if (!id.safeParse(emailId).success) {
    return { ok: false, errors: { _form: "Email not found." } };
  }
  const parsed = purchaseInputSchema.safeParse(payload);
  if (!parsed.success)
    return { ok: false, errors: toFieldErrors(parsed.error) };
  const res = await createFromReviewEmail(user, emailId, parsed.data);
  if (!res.ok) return res;
  redirect(`/purchases/${res.id}`);
}
