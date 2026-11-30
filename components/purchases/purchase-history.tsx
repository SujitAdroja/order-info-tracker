import { describeEvent, eventMeta } from "@/lib/purchases/events";
import { listPurchaseEvents } from "@/lib/purchases/service";
import type { CurrentUser } from "@/lib/session";

/** The order's history: what changed, when, from an email or by the user. */
export async function PurchaseHistory({
  user,
  purchaseId,
}: {
  user: CurrentUser;
  purchaseId: string;
}) {
  const events = await listPurchaseEvents(user, purchaseId);
  if (!events.length) return null;
  return (
    <section aria-labelledby="history" className="grid gap-3">
      <h2 id="history" className="font-medium">
        History
      </h2>
      <ol className="grid gap-2 text-sm" data-testid="purchase-history">
        {events.map((e) => (
          <li
            key={e.id}
            data-testid="history-event"
            className="grid gap-0.5 border-l-2 pl-3"
          >
            <span>{describeEvent(e)}</span>
            <span className="text-xs text-muted-foreground">
              {eventMeta(e)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
