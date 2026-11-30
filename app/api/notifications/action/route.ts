import { z } from "zod";
import {
  advanceItems,
  postponeDelivery,
  postponeItemCheck,
  setOrderStage,
} from "@/lib/purchases/service";
import { getCurrentUserOrNull } from "@/lib/session";

/**
 * Lock-screen buttons on reminders (Section 9), called by the service worker
 * with the session cookie (same origin). "returned" is the old button on
 * notifications sent before 2026-11-30.
 */
const bodySchema = z.object({
  purchaseId: z.uuid(),
  itemId: z.uuid().nullable().optional(),
  action: z.enum([
    "returned",
    "start_return",
    "kept",
    "arrived",
    "not_delivered",
    "picked_up",
    "not_picked_up",
    "refund_received",
    "refund_not_yet",
  ]),
});

export async function POST(request: Request) {
  const user = await getCurrentUserOrNull();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return Response.json({ error: "invalid_request" }, { status: 400 });
  const { purchaseId, action } = parsed.data;
  const itemIds = parsed.data.itemId ? [parsed.data.itemId] : null;

  let ok: boolean;
  switch (action) {
    case "returned":
    case "start_return":
      ok = (
        await advanceItems(user, purchaseId, { itemIds, step: "start_refund" })
      ).ok;
      break;
    case "kept":
      ok = (await advanceItems(user, purchaseId, { itemIds, step: "keep" })).ok;
      break;
    case "arrived":
      ok = (await setOrderStage(user, purchaseId, "delivered", null)).ok;
      break;
    case "not_delivered":
      ok = await postponeDelivery(user, purchaseId);
      break;
    case "picked_up":
      ok = (
        await advanceItems(user, purchaseId, { itemIds, step: "picked_up" })
      ).ok;
      break;
    case "refund_received":
      ok = (
        await advanceItems(user, purchaseId, {
          itemIds,
          step: "refund_received",
        })
      ).ok;
      break;
    case "not_picked_up":
    case "refund_not_yet":
      ok =
        !!parsed.data.itemId &&
        (await postponeItemCheck(
          user,
          purchaseId,
          parsed.data.itemId,
          action === "not_picked_up" ? "pickup" : "refund",
        ));
      break;
  }
  return ok
    ? Response.json({ ok: true })
    : Response.json({ error: "not_found" }, { status: 404 });
}
