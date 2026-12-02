import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import {
  ForwardingAddressCard,
  ForwardingAddressSkeleton,
} from "@/components/forwarding-address-card";
import { PurchaseCard } from "@/components/purchases/purchase-card";
import { ShareTip } from "@/components/shares/share-tip";
import { UnsavedSharesBanner } from "@/components/shares/unsaved-shares-banner";
import { buttonVariants } from "@/components/ui/button";
import { todayInTimeZone } from "@/lib/dates";
import {
  DASHBOARD_TAB_LABELS,
  DASHBOARD_TABS,
  bucketPurchases,
} from "@/lib/purchases/buckets";
import { listReviewEmails } from "@/lib/ingest/review";
import { ReviewList } from "@/components/review/review-list";
import { listPurchaseSummaries } from "@/lib/purchases/service";
import { getCurrentUser } from "@/lib/session";
import { ensureForwardingAddress } from "@/lib/users";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Dashboard" };

/** Purchase tabs, then Review (emails, not purchases). */
const TABS = [...DASHBOARD_TABS, "review"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = {
  ...DASHBOARD_TAB_LABELS,
  review: "Review",
};

const EMPTY: Record<Tab, string> = {
  orders:
    "Nothing on its way. Orders show up here until they're delivered — forward the order email or add it by hand.",
  delivered: "Delivered orders show up here while you can still return them.",
  returns:
    "No returns or refunds under way. Start a return from a delivered order and track it until the money is back.",
  history: "Kept, refunded and cancelled orders will show up here.",
  review:
    "Nothing to review. Emails we can't match to an order safely show up here.",
};

export default function DashboardPage({
  searchParams,
}: PageProps<"/dashboard">) {
  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <Link href="/add" className={buttonVariants({ size: "sm" })}>
          <PlusIcon aria-hidden />
          Add purchase
        </Link>
      </div>
      <UnsavedSharesBanner />
      <Suspense fallback={<DashboardSkeleton />}>
        <DashboardContent searchParams={searchParams} />
      </Suspense>
      {/* Below the lists: it appears after hydration and mustn't shift them. */}
      <ShareTip variant="dashboard" />
    </div>
  );
}

async function DashboardContent({
  searchParams,
}: {
  searchParams: PageProps<"/dashboard">["searchParams"];
}) {
  const [{ tab: rawTab, deleted }, user] = await Promise.all([
    searchParams,
    getCurrentUser(),
  ]);
  const [purchases, reviewEmails] = await Promise.all([
    listPurchaseSummaries(user),
    listReviewEmails(user),
  ]);
  const today = todayInTimeZone(user.timezone);

  if (purchases.length === 0 && reviewEmails.length === 0) {
    return (
      <>
        {deleted ? <DeletedNotice /> : null}
        <section className="rounded-xl border border-dashed p-6 text-center">
          <h2 className="font-medium">Nothing tracked yet</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
            Forward an order email to your address below, or add a purchase by
            hand. We&apos;ll track it until it arrives, then its return window.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link
              href="/onboarding?tab=auto-forward"
              className={buttonVariants({ variant: "outline" })}
            >
              Set up Gmail auto-forward
            </Link>
            <Link
              href="/add"
              className={buttonVariants({ variant: "outline" })}
            >
              Add a purchase manually
            </Link>
          </div>
        </section>
        <Suspense fallback={<ForwardingAddressSkeleton />}>
          <DashboardAddress userId={user.id} />
        </Suspense>
      </>
    );
  }

  const buckets = bucketPurchases(purchases, today);
  const count = (t: Tab) =>
    t === "review" ? reviewEmails.length : buckets[t].length;
  const requested = TABS.find((t) => t === rawTab);
  // Default to the first tab with something in it.
  const tab: Tab = requested ?? TABS.find((t) => count(t) > 0) ?? "orders";
  const refundPending = buckets.returns.reduce(
    (sum, p) => sum + p.refundPending,
    0,
  );
  const refundCurrency = buckets.returns.find((p) => p.currency)?.currency;

  return (
    <>
      {deleted ? <DeletedNotice /> : null}
      <nav aria-label="Purchase lists" className="-mx-5 overflow-x-auto px-5">
        <ul className="flex gap-1 border-b">
          {TABS.map((t) => (
            <li key={t}>
              <Link
                href={`/dashboard?tab=${t}`}
                aria-current={t === tab ? "page" : undefined}
                className={cn(
                  "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap",
                  t === tab
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {TAB_LABELS[t]}
                <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">
                  {count(t)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {tab !== "review" && reviewEmails.length ? (
        <Link
          href="/dashboard?tab=review"
          data-testid="review-banner"
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 hover:bg-amber-100 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-100 dark:hover:bg-amber-400/25"
        >
          {reviewEmails.length === 1
            ? "1 email needs you: we couldn't match it to an order."
            : `${reviewEmails.length} emails need you: we couldn't match them to an order.`}{" "}
          <span className="font-medium underline">Review</span>
        </Link>
      ) : null}

      {tab === "returns" && refundPending > 0 ? (
        <p
          data-testid="refund-pending"
          className="rounded-xl bg-muted px-4 py-3 text-sm"
        >
          <span className="font-medium">
            {formatMoney(refundPending.toFixed(2), refundCurrency ?? "INR")}
          </span>{" "}
          in refunds still to come back.
        </p>
      ) : null}

      {tab === "review" ? (
        reviewEmails.length ? (
          <ReviewList emails={reviewEmails} />
        ) : (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            {EMPTY.review}
          </p>
        )
      ) : buckets[tab].length ? (
        <ul className="grid gap-3" aria-label={TAB_LABELS[tab]}>
          {buckets[tab].map((p) => (
            <PurchaseCard key={p.id} purchase={p} today={today} tab={tab} />
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {EMPTY[tab]}
        </p>
      )}
    </>
  );
}

function DeletedNotice() {
  return (
    <p role="status" className="rounded-lg bg-muted px-4 py-2 text-sm">
      Purchase deleted.
    </p>
  );
}

async function DashboardAddress({ userId }: { userId: string }) {
  const address = await ensureForwardingAddress(userId);
  return <ForwardingAddressCard address={address} />;
}

function DashboardSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-3">
      <div className="h-10 animate-pulse rounded-lg bg-muted" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-24 animate-pulse rounded-xl bg-muted" />
      ))}
    </div>
  );
}
