import type { ReactNode } from "react";
import type { TimeBar } from "@/lib/analytics/compute";
import { formatISODate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Spent and refunded keep one colour each across the page, in both themes. */
const SPENT = "bg-emerald-700 dark:bg-emerald-400";
const REFUNDED = "bg-amber-600 dark:bg-amber-300";

const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.min(100, (part / whole) * 100)}%` : "0%";

/** Whole rupees in charts and tiles; the paise only add noise there. */
export function roundMoney(amount: number, currency: string): string {
  return formatMoney(Math.round(amount), currency) ?? "";
}

/** "₹12K", "₹1.2L": short enough for an axis. */
function axisMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(amount);
}

/** The next 1, 2 or 5 × 10ⁿ: a round number for the top of the axis. */
function roundUp(n: number): number {
  if (n <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 5, 10].map((m) => m * power).find((v) => v >= n)!;
}

function Key({ className, children }: { className: string; children: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden className={cn("size-2.5 rounded-sm", className)} />
      {children}
    </span>
  );
}

const barLabel = (b: TimeBar, pattern: string) =>
  b.unit === "year" ? b.key : formatISODate(`${b.key}-01`, pattern);

/** Ordered per month, split into what was spent and what came back. */
export function SpendingChart({
  bars,
  currency,
}: {
  bars: TimeBar[];
  currency: string;
}) {
  const top = roundUp(Math.max(...bars.map((b) => b.ordered)));
  // Up to 24 bars: name every second or third one when they get narrow.
  const every = Math.ceil(bars.length / 12);
  const hasRefunds = bars.some((b) => b.refunded > 0);
  return (
    <div className="grid gap-3">
      {hasRefunds ? (
        <div className="flex gap-4 text-xs text-muted-foreground">
          <Key className={SPENT}>Spent</Key>
          <Key className={REFUNDED}>Refunded</Key>
        </div>
      ) : null}
      {/* The table below carries the same numbers for screen readers. */}
      <div
        aria-hidden
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs"
      >
        <div className="flex h-44 flex-col justify-between text-right text-muted-foreground tabular-nums">
          <span className="-translate-y-1/2">{axisMoney(top, currency)}</span>
          <span>{axisMoney(top / 2, currency)}</span>
          <span className="translate-y-1/2">{axisMoney(0, currency)}</span>
        </div>
        <div className="relative h-44 border-b">
          <div className="absolute inset-x-0 top-0 border-t border-dashed" />
          <div className="absolute inset-x-0 top-1/2 border-t border-dashed" />
          <div className="relative flex h-full gap-1 sm:gap-2">
            {bars.map((b) => (
              <div
                key={b.key}
                title={`${barLabel(b, "MMMM yyyy")}: ${roundMoney(b.spent, currency)} spent${b.refunded ? `, ${roundMoney(b.refunded, currency)} refunded` : ""}`}
                className="flex h-full flex-1 flex-col justify-end gap-0.5 rounded-t-sm hover:bg-muted"
              >
                {b.refunded > 0 ? (
                  <div
                    className={cn("mx-auto w-full max-w-10", REFUNDED)}
                    style={{ height: percent(b.refunded, top) }}
                  />
                ) : null}
                {b.spent > 0 ? (
                  <div
                    className={cn("mx-auto w-full max-w-10", SPENT)}
                    style={{ height: percent(b.spent, top) }}
                  />
                ) : null}
              </div>
            ))}
          </div>
        </div>
        <span />
        <div className="flex gap-1 pt-1.5 text-center text-muted-foreground sm:gap-2">
          {bars.map((b, n) => (
            <span key={b.key} className="min-w-0 flex-1 overflow-visible">
              {n % every === 0 ? (
                b.unit === "year" ? (
                  b.key
                ) : (
                  <>
                    <span className="sm:hidden">{barLabel(b, "MMMMM")}</span>
                    <span className="hidden sm:inline">
                      {barLabel(b, "MMM")}
                    </span>
                  </>
                )
              ) : null}
            </span>
          ))}
        </div>
      </div>
      <details className="text-sm">
        <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
          See the numbers
        </summary>
        <table data-testid="spending-table" className="mt-2 w-full">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 font-medium">
                {bars[0]?.unit === "year" ? "Year" : "Month"}
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Ordered
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Refunded
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Spent
              </th>
            </tr>
          </thead>
          <tbody>
            {bars.toReversed().map((b) => (
              <tr key={b.key} className="border-t tabular-nums">
                <th scope="row" className="py-1.5 text-left font-normal">
                  {barLabel(b, "MMM yyyy")}
                </th>
                <td className="text-right">
                  {formatMoney(b.ordered, currency)}
                </td>
                <td className="text-right">
                  {formatMoney(b.refunded, currency)}
                </td>
                <td className="text-right">{formatMoney(b.spent, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

export type RankedRow = {
  key: string;
  label: string;
  detail?: string;
  value: number;
};

/** A list with a bar behind each amount: stores and categories. */
export function RankedBars({
  rows,
  currency,
  label,
}: {
  rows: RankedRow[];
  currency: string;
  label: string;
}) {
  const top = Math.max(...rows.map((r) => r.value));
  return (
    <ul aria-label={label} className="grid grid-cols-1 gap-3 text-sm">
      {rows.map((r) => (
        <li key={r.key} className="grid gap-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate">
              {r.label}
              {r.detail ? (
                <span className="text-muted-foreground"> · {r.detail}</span>
              ) : null}
            </span>
            <span className="shrink-0 font-medium tabular-nums">
              {roundMoney(r.value, currency)}
            </span>
          </div>
          <div aria-hidden className="h-2 rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", SPENT)}
              style={{ width: percent(r.value, top) }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid grid-cols-1 content-start gap-4 rounded-xl border bg-card p-4">
      <div>
        <h2 className="font-medium">{title}</h2>
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}
