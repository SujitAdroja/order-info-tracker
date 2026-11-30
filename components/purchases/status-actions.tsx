import { setPurchaseStatusAction } from "@/app/actions/purchases";
import { OnlineButton } from "@/components/pwa/online-button";
import type { PurchaseStatus, StatusAction } from "@/lib/purchases/status";

/**
 * Whole-order buttons. With exactly one item, its own buttons do the job, so
 * these only show for several items (do them all at once) or none (the
 * order itself). Plain forms, so they work before hydration too.
 */
export function StatusActions({
  purchaseId,
  status,
  itemCount,
  delivered,
}: {
  purchaseId: string;
  status: PurchaseStatus;
  itemCount: number;
  delivered: boolean;
}) {
  if (itemCount === 1) return null;
  const open = status === "active" || status === "expired";
  const all = itemCount > 1;
  const actions: { action: StatusAction; label: string; primary?: boolean }[] =
    !open
      ? itemCount === 0
        ? [{ action: "reopen", label: "Mark as active again" }]
        : []
      : !delivered
        ? [{ action: "cancelled", label: "Order cancelled" }]
        : [
            {
              action: "returned",
              label: all ? "Return all for refund" : "Return for refund",
              primary: true,
            },
            { action: "kept", label: all ? "Keeping all" : "Keeping it" },
          ];
  if (!actions.length) return null;

  return (
    <div className="flex flex-wrap gap-2" data-testid="order-actions">
      {actions.map(({ action, label, primary }) => (
        <form
          key={action}
          action={setPurchaseStatusAction.bind(null, purchaseId, action)}
        >
          <OnlineButton type="submit" variant={primary ? "default" : "outline"}>
            {label}
          </OnlineButton>
        </form>
      ))}
    </div>
  );
}
