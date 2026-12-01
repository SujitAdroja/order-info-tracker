import Link from "next/link";
import { CountdownChip } from "@/components/purchases/countdown-chip";
import { OrderStageChip } from "@/components/purchases/order-stage-chip";
import { StatusBadge } from "@/components/purchases/status-badge";
import { formatISODate, type ISODate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { DashboardTab } from "@/lib/purchases/buckets";
import { expectedDelivery } from "@/lib/purchases/order-stage";
import type { PurchaseSummary } from "@/lib/purchases/service";

const chip = "inline-flex h-6 items-center rounded-full px-2.5 text-xs";

export function PurchaseCard({
  purchase: p,
  today,
  tab,
}: {
  purchase: PurchaseSummary;
  today: ISODate;
  tab: DashboardTab;
}) {
  const money = formatMoney(p.totalAmount, p.currency);
  const expected = expectedDelivery(p);
  // Past its expected date with no answer yet: probably here, please confirm.
  const assumedDelivered =
    tab === "delivered" && expected !== null && expected < today;

  return (
    <li>
      <Link
        href={`/purchases/${p.id}`}
        data-testid="purchase-card"
        className="grid gap-2 rounded-xl border bg-card p-4 transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <span className="font-medium break-words">{p.title}</span>
          {p.status !== "active" && tab !== "returns" ? (
            <StatusBadge status={p.status} />
          ) : null}
        </div>
        <span className="text-sm text-muted-foreground">
          {[
            p.storeName,
            money,
            `Ordered ${p.orderDateEstimated ? "~" : ""}${formatISODate(p.orderDate)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <div className="flex flex-wrap gap-2">
          {tab === "orders" ? <OrderStageChip p={p} today={today} /> : null}
          {tab === "delivered" && p.returnDeadline ? (
            <CountdownChip
              kind="return"
              deadline={p.returnDeadline}
              today={today}
              estimated={p.returnDeadlineEstimated}
            />
          ) : null}
          {assumedDelivered ? (
            <span
              data-testid="assumed-delivered"
              className={`${chip} bg-amber-100 font-medium text-amber-900 dark:bg-amber-400/15 dark:text-amber-200`}
            >
              Arrived {formatISODate(expected!, "d MMM")}? Confirm
            </span>
          ) : null}
          {tab === "returns" && p.returnStageLabel ? (
            <span
              data-testid="return-stage"
              className={`${chip} bg-primary/10 font-medium text-primary`}
            >
              {p.returnStageLabel}
            </span>
          ) : null}
          {tab === "returns" && p.refundPending > 0 ? (
            <span data-testid="refund-line" className={`${chip} border`}>
              Refund{" "}
              {formatMoney(p.refundPending.toFixed(2), p.currency ?? "INR")}
              {p.refundExpectedBy
                ? p.refundExpectedBy < today
                  ? " · late"
                  : ` by ${formatISODate(p.refundExpectedBy, "d MMM")}`
                : ""}
            </span>
          ) : null}
          {p.nonReturnable && tab !== "history" ? (
            <span className={`${chip} border`}>Final sale</span>
          ) : null}
          {p.needsReview && tab !== "history" ? (
            <span
              data-testid="check-details"
              className={`${chip} bg-amber-100 font-medium text-amber-900 dark:bg-amber-400/15 dark:text-amber-200`}
            >
              Check details
            </span>
          ) : null}
        </div>
      </Link>
    </li>
  );
}
