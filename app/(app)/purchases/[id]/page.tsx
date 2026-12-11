import { PencilIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment, Suspense } from "react";
import { z } from "zod";
import { CountdownChip } from "@/components/purchases/countdown-chip";
import { DeletePurchaseButton } from "@/components/purchases/delete-purchase-button";
import { EmailProvenance } from "@/components/purchases/email-provenance";
import { ItemJourney } from "@/components/purchases/item-journey";
import { OrderProgress } from "@/components/purchases/order-progress";
import { PurchaseHistory } from "@/components/purchases/purchase-history";
import { ReviewCallout } from "@/components/purchases/review-callout";
import { StatusActions } from "@/components/purchases/status-actions";
import { StatusBadge } from "@/components/purchases/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { formatISODate } from "@/lib/dates";
import type { DeadlineResult, ReturnBase } from "@/lib/deadlines/compute";
import { FEATURES } from "@/lib/features";
import { formatMoney } from "@/lib/format";
import {
  getPurchaseDetail,
  type PurchaseDetail,
} from "@/lib/purchases/service";
import { getCurrentUser } from "@/lib/session";
import { paidValues, returnInProgress } from "@/lib/purchases/journey";
import { expectedDelivery, orderStage } from "@/lib/purchases/order-stage";

export const metadata: Metadata = { title: "Purchase" };

export default function PurchasePage({ params }: PageProps<"/purchases/[id]">) {
  return (
    <Suspense
      fallback={
        <div
          aria-busy="true"
          className="h-96 animate-pulse rounded-xl bg-muted"
        />
      }
    >
      <PurchaseContent params={params} />
    </Suspense>
  );
}

async function PurchaseContent({
  params,
}: {
  params: PageProps<"/purchases/[id]">["params"];
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const user = await getCurrentUser();
  const p = await getPurchaseDetail(user, id);
  if (!p) notFound();

  const title =
    p.items.length === 1
      ? p.items[0].name
      : p.items.length > 1
        ? `${p.items[0].name} + ${p.items.length - 1} more`
        : p.storeName;
  const money = formatMoney(p.totalAmount, p.currency);
  const expected = expectedDelivery(p);
  // Returns open once delivered, or once the expected date has passed.
  const delivered =
    orderStage(p) === "delivered" || (expected !== null && expected < p.today);
  // The deadline matters once it's delivered, and until a return starts.
  const showDeadline =
    delivered &&
    !(
      p.items.length === 1 &&
      returnInProgress({ returnStage: p.items[0].returnStage ?? null })
    );

  return (
    <article className="grid gap-6">
      <header className="grid gap-2">
        <Link
          href="/dashboard"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← Dashboard
        </Link>
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight break-words">
            {title}
          </h1>
          <StatusBadge status={p.status} />
        </div>
        <p className="text-sm text-muted-foreground">
          {[p.storeName, money].filter(Boolean).join(" · ")}
        </p>
      </header>

      {p.status !== "returned" && p.status !== "cancelled" ? (
        <ReviewCallout
          purchaseId={p.id}
          reasons={[
            ...new Set([...p.reviewReasons, ...p.computed.reviewReasons]),
          ]}
        />
      ) : null}

      {p.status !== "cancelled" ? (
        <OrderProgress
          purchaseId={p.id}
          stage={orderStage(p)}
          orderDate={p.orderDate}
          shippedOn={p.shippedOn}
          outForDeliveryOn={p.outForDeliveryOn}
          expected={expected}
          deliveredOn={
            p.deliveryDate && !p.deliveryDateEstimated ? p.deliveryDate : null
          }
          today={p.today}
        />
      ) : null}

      {p.items.length === 1 ? (
        // One item: its return and its buttons in one card.
        <section
          aria-labelledby="return"
          data-testid="item-row"
          className="grid gap-3 rounded-xl border bg-card p-4 text-sm"
        >
          <h2 id="return" className="sr-only">
            Return
          </h2>
          {showDeadline ? <ReturnSummary p={p} /> : null}
          <ItemBody p={p} index={0} delivered={delivered} />
        </section>
      ) : (
        <>
          {showDeadline ? (
            <section
              aria-labelledby="return"
              className="grid gap-2 rounded-xl border bg-card p-4 text-sm"
            >
              <h2 id="return" className="sr-only">
                Return
              </h2>
              <ReturnSummary p={p} />
            </section>
          ) : null}
          <StatusActions
            purchaseId={p.id}
            status={p.status}
            itemCount={p.items.length}
            delivered={delivered}
          />
          {p.items.length ? (
            <section aria-labelledby="items" className="grid gap-3">
              <h2 id="items" className="font-medium">
                Items ({p.items.length})
              </h2>
              <ul className="grid gap-3">
                {p.items.map((item, i) => (
                  <li
                    key={item.id}
                    data-testid="item-row"
                    className="grid gap-2 rounded-xl border bg-card p-4 text-sm"
                  >
                    <ItemBody p={p} index={i} delivered={delivered} named />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}

      <details className="group rounded-xl border" data-testid="order-details">
        <summary className="cursor-pointer px-4 py-3 font-medium">
          Order details
        </summary>
        <div className="grid gap-5 border-t px-4 py-4">
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_1fr]">
            {p.externalOrderId ? (
              <>
                <dt className="text-muted-foreground">Order number</dt>
                <dd className="font-mono break-all">{p.externalOrderId}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Ordered</dt>
            <dd>
              {formatISODate(p.orderDate)}
              {p.orderDateEstimated ? (
                <span className="text-muted-foreground">
                  {" "}
                  (estimated from the email&apos;s date)
                </span>
              ) : null}
            </dd>
            <dt className="text-muted-foreground">
              {p.deliveryDateEstimated ? "Expected" : "Delivered"}
            </dt>
            <dd>
              {p.deliveryDate ? formatISODate(p.deliveryDate) : "Not yet"}
            </dd>
            <ReturnWindow p={p} />
            {p.notes ? (
              <>
                <dt className="text-muted-foreground">Notes</dt>
                <dd className="whitespace-pre-wrap">{p.notes}</dd>
              </>
            ) : null}
            <ItemExtras p={p} />
            <dt className="text-muted-foreground">Added</dt>
            <dd>{p.source === "manual" ? "By you" : "From email"}</dd>
          </dl>
          {p.source === "email" ? (
            <Suspense fallback={null}>
              <EmailProvenance userId={user.id} purchaseId={p.id} />
            </Suspense>
          ) : null}
          <Suspense fallback={null}>
            <PurchaseHistory user={user} purchaseId={p.id} />
          </Suspense>
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Link
          href={`/purchases/${p.id}/edit`}
          className={buttonVariants({ variant: "outline" })}
        >
          <PencilIcon aria-hidden />
          Edit
        </Link>
        <DeletePurchaseButton purchaseId={p.id} />
      </div>
    </article>
  );
}

const BASE_LABEL: Record<ReturnBase, string> = {
  delivery: "delivery",
  expected_delivery: "expected delivery",
  order: "order date",
};

const SOURCE_LABEL: Record<
  NonNullable<DeadlineResult["returnWindowSource"]>,
  string
> = {
  user: "you set this",
  email: "stated in the order email",
  category: "store policy for this category",
  store: "store policy",
  default: "our estimate — change it if the store says otherwise",
};

function ReturnSummary({ p }: { p: PurchaseDetail }) {
  const c = p.computed;
  const line = (text: string) => (
    <p className="text-muted-foreground">{text}</p>
  );
  // Returned, cancelled or kept: the item below says how it went.
  if (p.status === "returned" || p.status === "cancelled") return null;
  if (p.status === "kept") return line("You're keeping it.");
  if (c.nonReturnable) return line("Final sale, can't be returned.");
  if (!c.returnDeadline)
    return line("Return window unknown. Set it with Edit.");

  return (
    <div className="flex flex-wrap items-center gap-2">
      <CountdownChip
        kind="return"
        deadline={c.returnDeadline}
        today={p.today}
        estimated={c.returnDeadlineEstimated}
      />
      <span data-testid="return-deadline">
        {c.returnDeadlineEstimated ? "About " : "By "}
        {formatISODate(c.returnDeadline)}
      </span>
      {FEATURES.warranty ? <WarrantySummary p={p} /> : null}
    </div>
  );
}

/** How the return window was worked out (for the details). */
function ReturnWindow({ p }: { p: PurchaseDetail }) {
  const c = p.computed;
  if (!c.returnDeadline || !c.returnWindowDays) return null;
  return (
    <>
      <dt className="text-muted-foreground">Return window</dt>
      <dd>
        {c.returnWindowDays} days from {BASE_LABEL[c.returnBase]}
        {c.returnWindowSource ? ` (${SOURCE_LABEL[c.returnWindowSource]})` : ""}
        {c.returnDeadlineEstimated
          ? ". Estimated until the delivery date is confirmed."
          : ""}
      </dd>
    </>
  );
}

/** Serial numbers and warranty: rarely needed, so in the details. */
function ItemExtras({ p }: { p: PurchaseDetail }) {
  const rows = p.items.flatMap((item, i) => {
    const c = p.computed.items[i];
    const who = p.items.length > 1 ? `${item.name}: ` : "";
    return [
      item.serialNumber
        ? { k: `s${i}`, label: "Serial", text: `${who}${item.serialNumber}` }
        : null,
      FEATURES.warranty && c.warrantyEnd
        ? {
            k: `w${i}`,
            label: "Warranty",
            text: `${who}until ${formatISODate(c.warrantyEnd)}${
              c.warrantyMonthsIsDefault ? " (typical for this category)" : ""
            }`,
          }
        : null,
      FEATURES.warranty && item.extendedWarrantyEnd
        ? {
            k: `e${i}`,
            label: "Extended warranty",
            text: `${who}until ${formatISODate(item.extendedWarrantyEnd)}`,
          }
        : null,
    ].filter((r) => r !== null);
  });
  return rows.map((r) => (
    <Fragment key={r.k}>
      <dt className="text-muted-foreground">{r.label}</dt>
      <dd className="font-mono break-all">{r.text}</dd>
    </Fragment>
  ));
}

function WarrantySummary({ p }: { p: PurchaseDetail }) {
  const end = p.computed.latestWarrantyEnd;
  if (!end) return null;
  return (
    <span className="flex items-center gap-2">
      <CountdownChip kind="warranty" deadline={end} today={p.today} />
      <span data-testid="warranty-end">Until {formatISODate(end)}</span>
    </span>
  );
}

function ItemBody({
  p,
  index,
  delivered,
  named = false,
}: {
  p: PurchaseDetail;
  index: number;
  delivered: boolean;
  /** Several items: say which one (one item: the page title already does). */
  named?: boolean;
}) {
  const item = p.items[index];
  const c = p.computed.items[index];
  // What this item really cost, for the refund to suggest.
  const paidValue = paidValues(p.items, p.totalAmount)[index];
  const price = formatMoney(item.unitPrice, p.currency);
  const ownReturn =
    named && c.returnDeadline && c.returnDeadline !== p.computed.returnDeadline
      ? `return by ${formatISODate(c.returnDeadline)}`
      : null;
  const status =
    item.itemStatus === "kept"
      ? "Keeping"
      : item.itemStatus === "cancelled"
        ? "Cancelled"
        : null;
  const meta = [
    item.quantity > 1 ? `Qty ${item.quantity}` : null,
    named ? price : null,
    ownReturn,
  ].filter(Boolean);

  return (
    <>
      {named || status || meta.length ? (
        <div className="grid gap-0.5">
          <div className="flex items-start justify-between gap-3">
            {named ? (
              <span className="font-medium break-words">{item.name}</span>
            ) : (
              <span />
            )}
            {status ? (
              <span className="shrink-0 text-xs text-muted-foreground">
                {status}
              </span>
            ) : null}
          </div>
          {meta.length ? (
            <span className="text-muted-foreground">{meta.join(" · ")}</span>
          ) : null}
        </div>
      ) : null}
      <ItemJourney
        purchaseId={p.id}
        item={{ ...item, paidValue }}
        delivered={delivered}
        currency={p.currency}
        orderDate={p.orderDate}
        today={p.today}
      />
    </>
  );
}
