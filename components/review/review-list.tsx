import { ReviewActions } from "@/components/review/review-actions";
import type { EmailReviewReason } from "@/lib/db/schema";
import { formatISODate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { ReviewEmail } from "@/lib/ingest/review";

const REASON: Record<EmailReviewReason, string> = {
  unmatched_order: "It's about an order we don't have yet.",
  ambiguous_order_match: "It could belong to more than one of your orders.",
  insufficient_order_identity: "We couldn't tell which order it's about.",
  critical_extraction_failure: "We couldn't read this email.",
};

const EMAIL_TYPE: Record<string, string> = {
  order_confirmation: "Order confirmation",
  shipped: "Shipping update",
  delivered: "Delivered",
  cancelled: "Cancellation",
  return_initiated: "Return",
  refund: "Refund",
};

/** The Review tab: emails we couldn't place safely, with what we read. */
export function ReviewList({ emails }: { emails: ReviewEmail[] }) {
  return (
    <ul className="grid gap-3" aria-label="Review" data-testid="review-list">
      {emails.map((e) => (
        <li
          key={e.id}
          data-testid="review-email"
          className="grid gap-3 rounded-xl border bg-card p-4 text-sm"
        >
          <EmailSummary email={e} />
          <ReviewActions
            emailId={e.id}
            canRead={Boolean(e.data?.reviews.length)}
            candidates={e.candidates.map((c) => ({
              id: c.id,
              label: [
                c.title,
                formatMoney(c.totalAmount, c.currency),
                `ordered ${formatISODate(c.orderDate)}`,
                c.externalOrderId ? `#${c.externalOrderId}` : null,
              ]
                .filter(Boolean)
                .join(" · "),
            }))}
          />
        </li>
      ))}
    </ul>
  );
}

function EmailSummary({ email: e }: { email: ReviewEmail }) {
  const order = e.data?.reviews[0]?.order;
  const items = order?.items.map((i) => i.name) ?? [];
  const facts = order
    ? [
        order.external_order_id ? `Order ${order.external_order_id}` : null,
        order.order_date ? `ordered ${formatISODate(order.order_date)}` : null,
        formatMoney(
          order.total_amount === null ? null : order.total_amount.toFixed(2),
          order.currency,
        ),
      ].filter(Boolean)
    : [];

  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">
          {order ? (EMAIL_TYPE[order.email_type] ?? "Email") : "Email"}
          {e.data ? ` from ${e.data.storeName}` : ""}
        </span>
        <span className="text-xs text-muted-foreground">
          Received {formatISODate(e.receivedAt.toISOString().slice(0, 10))}
        </span>
      </div>
      <p data-testid="review-reason">{REASON[e.reason]}</p>
      {e.data?.subject ? (
        <p className="break-words text-muted-foreground">“{e.data.subject}”</p>
      ) : !e.data ? (
        <p className="text-muted-foreground">
          From {e.fromDomain ?? "an unknown sender"}.
        </p>
      ) : null}
      {facts.length ? (
        <p className="text-muted-foreground">{facts.join(" · ")}</p>
      ) : null}
      {items.length ? (
        <p className="text-muted-foreground">Items: {items.join(", ")}</p>
      ) : null}
    </div>
  );
}
