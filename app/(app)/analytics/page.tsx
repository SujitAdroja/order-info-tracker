import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import {
  Panel,
  RankedBars,
  roundMoney,
  SpendingChart,
} from "@/components/analytics/charts";
import { buttonVariants } from "@/components/ui/button";
import {
  computeAnalytics,
  computeRightNow,
  currenciesIn,
  DEFAULT_PERIOD,
  PERIODS,
  type Analytics,
  type Period,
  type RightNow,
} from "@/lib/analytics/compute";
import { listAnalyticsPurchases } from "@/lib/analytics/service";
import { formatISODate, todayInTimeZone } from "@/lib/dates";
import { CATEGORY_LABELS } from "@/lib/purchases/constants";
import { getCurrentUser } from "@/lib/session";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Analytics" };

const PERIOD_LABELS: Record<Period, string> = {
  "1m": "This month",
  "3m": "3 months",
  "6m": "6 months",
  "12m": "12 months",
  all: "All time",
};

/** Five choices have to fit a phone's width. */
const SHORT_LABELS: Partial<Record<Period, string>> = {
  "3m": "3 mo",
  "6m": "6 mo",
  "12m": "12 mo",
  all: "All",
};

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;
const days = (n: number) => plural(Math.round(n), "day");

export default function AnalyticsPage({
  searchParams,
}: PageProps<"/analytics">) {
  return (
    <div className="grid grid-cols-1 gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Analytics</h1>
      <Suspense fallback={<AnalyticsSkeleton />}>
        <AnalyticsContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function AnalyticsContent({
  searchParams,
}: {
  searchParams: PageProps<"/analytics">["searchParams"];
}) {
  const [params, user] = await Promise.all([searchParams, getCurrentUser()]);
  const purchases = await listAnalyticsPurchases(user);
  if (!purchases.length) {
    return (
      <section className="rounded-xl border border-dashed p-6 text-center">
        <h2 className="font-medium">Nothing to analyse yet</h2>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
          Once you track an order, you&apos;ll see what you spend, where, and
          what you get back.
        </p>
        <Link
          href="/add"
          className={cn(buttonVariants({ variant: "outline" }), "mt-4")}
        >
          Add a purchase
        </Link>
      </section>
    );
  }

  const today = todayInTimeZone(user.timezone);
  const period = PERIODS.find((p) => p === params.period) ?? DEFAULT_PERIOD;
  const currencies = currenciesIn(purchases, user.defaultCurrency);
  const currency =
    currencies.find((c) => c === params.currency) ?? currencies[0];
  const own = purchases.filter(
    (p) => (p.currency ?? user.defaultCurrency) === currency,
  );
  const data = computeAnalytics(own, period, today);
  const now = computeRightNow(own, today);
  const href = (p: Period, c: string) =>
    `/analytics?period=${p}${c === currencies[0] ? "" : `&currency=${c}`}`;

  return (
    <>
      <RightNowTiles now={now} currency={currency} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Choices
          label="Period"
          options={PERIODS.map((p) => ({
            key: p,
            label: PERIOD_LABELS[p],
            short: SHORT_LABELS[p],
            href: href(p, currency),
            current: p === period,
          }))}
        />
        {currencies.length > 1 ? (
          <Choices
            label="Currency"
            options={currencies.map((c) => ({
              key: c,
              label: c,
              href: href(period, c),
              current: c === currency,
            }))}
          />
        ) : null}
      </div>
      {data.totals.orders === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {data.cancelledOrders
            ? "Only cancelled orders in this period."
            : period === "1m"
              ? "No orders yet this month."
              : "No orders in this period. Try a longer one."}
        </p>
      ) : (
        <Report data={data} currency={currency} />
      )}
    </>
  );
}

function RightNowTiles({ now, currency }: { now: RightNow; currency: string }) {
  if (!now.refundsDue && !now.returnableOrders) return null;
  return (
    <section aria-labelledby="right-now" className="grid gap-2">
      <h2 id="right-now" className="text-sm font-medium">
        Right now
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {now.refundsDue ? (
          <Link
            href="/dashboard?tab=returns"
            data-testid="refund-due"
            className="rounded-xl border bg-card p-4 hover:bg-muted"
          >
            <Figure
              label="Refunds still to come"
              value={roundMoney(now.refundDue, currency)}
              detail={
                now.refundsLate
                  ? `${plural(now.refundsDue, "refund")}, ${now.refundsLate} late`
                  : plural(now.refundsDue, "refund")
              }
            />
          </Link>
        ) : null}
        {now.returnableOrders ? (
          <Link
            href="/dashboard?tab=delivered"
            data-testid="returnable"
            className="rounded-xl border bg-card p-4 hover:bg-muted"
          >
            <Figure
              label="You can still return"
              value={roundMoney(now.returnable, currency)}
              detail={plural(now.returnableOrders, "order")}
            />
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function versusLastMonth(
  spent: number,
  last: number,
  money: (n: number) => string,
): string {
  const diff = Math.round(spent - last);
  if (diff === 0) return "same as this time last month";
  return `${money(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than this time last month`;
}

function Report({ data, currency }: { data: Analytics; currency: string }) {
  const { totals, returns, delivery } = data;
  const money = (n: number) => roundMoney(n, currency);
  const hasMoney = totals.pricedOrders > 0;
  return (
    <>
      {hasMoney ? (
        <section
          aria-label="Totals"
          className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-4 sm:grid-cols-4"
        >
          <div data-testid="total-spent">
            <Figure
              label="Spent"
              value={money(totals.spent)}
              detail={
                data.lastMonthSpent === null
                  ? "after refunds"
                  : versusLastMonth(totals.spent, data.lastMonthSpent, money)
              }
            />
          </div>
          <div data-testid="total-ordered">
            <Figure
              label="Ordered"
              value={money(totals.ordered)}
              detail={plural(totals.orders, "order")}
            />
          </div>
          <div data-testid="total-refunded">
            <Figure
              label="Refunded"
              value={money(totals.refunded)}
              detail="back with you"
            />
          </div>
          <Figure
            label="Average order"
            value={money(totals.averageOrder ?? 0)}
          />
        </section>
      ) : null}

      {hasMoney ? (
        <>
          {/* One bar says nothing the totals don't. */}
          {data.bars.length > 1 ? (
            <Panel
              title={
                data.bars[0]?.unit === "year"
                  ? "Spending by year"
                  : "Spending by month"
              }
            >
              <SpendingChart bars={data.bars} currency={currency} />
            </Panel>
          ) : null}
          <div
            className={cn(
              "grid grid-cols-1 gap-6",
              data.categories.length && "md:grid-cols-2",
            )}
          >
            <Panel title="Where you spend">
              <RankedBars
                label="Spending by store"
                currency={currency}
                rows={[
                  ...data.stores.map((s) => ({
                    key: s.name.toLowerCase(),
                    label: s.name,
                    detail: plural(s.orders, "order"),
                    value: s.spent,
                  })),
                  ...(data.otherStores
                    ? [
                        {
                          key: "·other",
                          label: `${data.otherStores.stores} other stores`,
                          detail: plural(data.otherStores.orders, "order"),
                          value: data.otherStores.spent,
                        },
                      ]
                    : []),
                ]}
              />
            </Panel>
            {data.categories.length ? (
              <Panel title="What you buy">
                <RankedBars
                  label="Spending by category"
                  currency={currency}
                  rows={data.categories.map((c) => ({
                    key: c.category ?? "·none",
                    label: c.category
                      ? CATEGORY_LABELS[c.category]
                      : "No category",
                    value: c.spent,
                  }))}
                />
              </Panel>
            ) : null}
          </div>
        </>
      ) : null}

      <Panel title="Returns and delivery">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div data-testid="return-rate">
            <Figure
              label="Items returned"
              value={
                returns.rate === null
                  ? "–"
                  : `${Math.round(returns.rate * 100)}%`
              }
              detail={`${returns.returned} of ${returns.items}`}
            />
          </div>
          <Figure label="Items replaced" value={String(returns.replaced)} />
          <Figure
            label="Refund takes"
            value={returns.refundDays === null ? "–" : days(returns.refundDays)}
            detail={
              returns.refundsTimed
                ? `average of ${returns.refundsTimed}`
                : "no refunds yet"
            }
          />
          <Figure
            label="Delivery takes"
            value={delivery.days === null ? "–" : days(delivery.days)}
            detail={
              delivery.orders
                ? `average of ${delivery.orders}`
                : "no dates known"
            }
          />
        </div>
      </Panel>

      {data.biggest.length > 1 ? (
        <Panel title="Biggest orders">
          <ol aria-label="Biggest orders" className="-my-2 divide-y text-sm">
            {data.biggest.map((b) => (
              <li key={b.id}>
                <Link
                  href={`/purchases/${b.id}`}
                  className="flex items-baseline justify-between gap-3 py-2.5 hover:underline"
                >
                  <span className="min-w-0 truncate">
                    {b.title}
                    <span className="text-muted-foreground">
                      {" "}
                      · {b.storeName} · {formatISODate(b.orderDate)}
                    </span>
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">
                    {money(b.value)}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </Panel>
      ) : null}

      <p
        data-testid="analytics-notes"
        className="text-xs text-muted-foreground"
      >
        Refunds count in the month you placed the order.
        {data.cancelledOrders
          ? ` ${plural(data.cancelledOrders, "cancelled order")} not counted.`
          : ""}
        {data.unpricedOrders
          ? ` ${plural(data.unpricedOrders, "order")} without an amount left out of the money figures.`
          : ""}
      </p>
    </>
  );
}

function Figure({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold tracking-tight tabular-nums">
        {value}
      </p>
      {detail ? (
        <p className="text-xs text-muted-foreground">{detail}</p>
      ) : null}
    </div>
  );
}

function Choices({
  label,
  options,
}: {
  label: string;
  options: {
    key: string;
    label: string;
    short?: string;
    href: string;
    current: boolean;
  }[];
}) {
  return (
    <nav aria-label={label}>
      <ul className="flex rounded-lg bg-muted p-0.5 text-sm font-medium">
        {options.map((o) => (
          <li key={o.key}>
            <Link
              href={o.href}
              scroll={false}
              aria-current={o.current ? "true" : undefined}
              className={cn(
                "block rounded-md px-2 py-1.5 whitespace-nowrap sm:px-3",
                o.current
                  ? "bg-background text-foreground shadow-sm"
                  : "text-foreground/75 hover:text-foreground",
              )}
            >
              {o.short ? (
                <>
                  <span className="sm:hidden">{o.short}</span>
                  <span className="hidden sm:inline">{o.label}</span>
                </>
              ) : (
                o.label
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function AnalyticsSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-6">
      <div className="h-24 animate-pulse rounded-xl bg-muted" />
      <div className="h-64 animate-pulse rounded-xl bg-muted" />
      <div className="h-48 animate-pulse rounded-xl bg-muted" />
    </div>
  );
}
