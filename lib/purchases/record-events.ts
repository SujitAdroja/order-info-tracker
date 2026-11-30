import "server-only";
import type { Db, Tx } from "@/lib/db";
import { purchaseEvents } from "@/lib/db/schema";
import type { PurchaseEventInput } from "@/lib/purchases/events";

/** Writes history rows in the caller's transaction (no-op when empty). */
export async function recordEvents(
  db: Db | Tx,
  userId: string,
  events: PurchaseEventInput[],
): Promise<void> {
  if (!events.length) return;
  await db.insert(purchaseEvents).values(
    events.map((e) => ({
      userId,
      purchaseId: e.purchaseId,
      itemId: e.itemId ?? null,
      inboundEmailId: e.inboundEmailId ?? null,
      kind: e.kind,
      source: e.source,
      occurredOn: e.occurredOn,
      before: e.before ?? null,
      after: e.after ?? null,
    })),
  );
}
