"use client";

import { CheckIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { advanceItemsAction } from "@/app/actions/returns";
import { OnlineButton } from "@/components/pwa/online-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatISODate, type ISODate } from "@/lib/dates";
import {
  defaultRefund,
  journeySteps,
  nextSteps,
  RETURN_STAGE_LABELS,
  RETURN_STEP_LABELS,
  returnInProgress,
  type JourneyItem,
  type ReturnStep,
} from "@/lib/purchases/journey";
import { refundLine } from "@/lib/purchases/refund-line";
import { cn } from "@/lib/utils";

/** Steps that ask for a date or an amount before saving. */
const NEEDS_FORM: ReadonlySet<ReturnStep> = new Set([
  "start_refund",
  "pickup_scheduled",
  "refund_received",
  "replacement_delivered",
]);

/** Ways out of a return rather than steps along it: shown quieter. */
const SIDE_STEPS: ReadonlySet<ReturnStep> = new Set([
  "cancel_return",
  "return_rejected",
  "undo",
]);

const DONE_TOAST: Partial<Record<ReturnStep, string>> = {
  start_refund: "Return started. We'll track it until the refund arrives.",
  start_replacement: "Replacement started.",
  keep: "Marked as kept. No more return reminders for it.",
  cancel_order: "Marked as cancelled. We'll track the refund.",
  no_refund: "Done. Nothing to refund.",
  refund_received: "Refund received. All done!",
  cancel_return: "Return cancelled. The item is yours again.",
  return_rejected: "Noted: the store rejected the return.",
  replacement_delivered: "Replacement delivered. Its return window restarts.",
  undo: "Undone.",
};

export type JourneyItemView = JourneyItem & { id: string; name: string };

/**
 * One item's return / refund / replacement journey on the purchase page:
 * what happened so far (with dates) and the next step as a button.
 */
export function ItemJourney({
  purchaseId,
  item,
  delivered,
  currency,
  orderDate,
  today,
}: {
  purchaseId: string;
  item: JourneyItemView;
  /** Returns are only possible after delivery; before it, cancel. */
  delivered: boolean;
  currency: string | null;
  orderDate: ISODate;
  today: ISODate;
}) {
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState<ReturnStep | null>(null);
  const [on, setOn] = useState(today);
  const [amount, setAmount] = useState(
    item.refundAmount ?? defaultRefund(item) ?? "",
  );

  const steps: ReturnStep[] =
    !delivered && item.returnStage === null && item.itemStatus === "active"
      ? ["cancel_order"]
      : nextSteps(item);
  // What happened, and only the next step still to come.
  const all = journeySteps(item);
  const next = all.findIndex((s) => !s.done);
  const timeline = next === -1 ? all : all.slice(0, next + 1);

  // During a return: the next step and the last one ("Got the refund") as
  // buttons; skipping ahead and ways out sit under "More options".
  const forward = steps.filter((s) => !SIDE_STEPS.has(s));
  let shown =
    returnInProgress(item) && forward.length > 2
      ? [forward[0], forward[forward.length - 1]]
      : forward;
  let more = steps.filter((s) => !shown.includes(s));
  if (!shown.length) [shown, more] = [more, []];

  const run = (step: ReturnStep, date: ISODate | null, money: string | null) =>
    startTransition(async () => {
      const res = await advanceItemsAction({
        purchaseId,
        itemIds: [item.id],
        step,
        on: date,
        amount: money,
      });
      if (res.ok) {
        setForm(null);
        toast.success(
          DONE_TOAST[step] ?? `${RETURN_STEP_LABELS[step]}: saved.`,
        );
      } else {
        toast.error(res.error);
      }
    });

  const click = (step: ReturnStep) => {
    if (NEEDS_FORM.has(step)) {
      setOn(today);
      setForm(step);
    } else {
      run(step, null, null);
    }
  };

  const refundAmount = item.refundAmount ?? defaultRefund(item);

  return (
    <div className="grid gap-3" data-testid="item-journey">
      {timeline.length ? (
        <ol className="grid gap-1.5" aria-label={`${item.name}: return`}>
          {timeline.map(({ stage, on: date, done }) => (
            <li
              key={stage}
              data-testid="journey-step"
              data-done={done}
              className={cn(
                "flex items-center gap-2",
                done ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "grid size-4 place-items-center rounded-full border",
                  done && "border-primary bg-primary text-primary-foreground",
                )}
              >
                {done ? <CheckIcon className="size-3" /> : null}
              </span>
              <span>
                {RETURN_STAGE_LABELS[stage]}
                {date && done ? ` · ${formatISODate(date, "d MMM")}` : ""}
                {stage === "pickup_scheduled" && date && !done
                  ? ` · ${formatISODate(date, "d MMM")}`
                  : ""}
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      {item.returnType === "refund" && item.returnStage ? (
        <p className="text-muted-foreground" data-testid="refund-status">
          {refundLine(item, { amount: refundAmount, currency, today })}
        </p>
      ) : null}

      {form ? (
        <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2 sm:items-end">
          {form === "start_refund" || form === "refund_received" ? (
            <div className="grid gap-2">
              <Label htmlFor={`amount-${item.id}`}>Refund amount</Label>
              <Input
                id={`amount-${item.id}`}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
          ) : null}
          {form !== "start_refund" ? (
            <div className="grid gap-2">
              <Label htmlFor={`on-${item.id}`}>
                {form === "pickup_scheduled"
                  ? "Pickup on"
                  : form === "refund_received"
                    ? "Received on"
                    : "Arrived on"}
              </Label>
              <Input
                id={`on-${item.id}`}
                type="date"
                value={on}
                min={orderDate}
                max={form === "pickup_scheduled" ? undefined : today}
                onChange={(e) => setOn(e.target.value)}
              />
            </div>
          ) : null}
          <div className="flex gap-2 sm:col-span-2">
            <OnlineButton
              disabled={pending || !on}
              onClick={() =>
                run(
                  form,
                  form === "start_refund" ? null : on,
                  form === "start_refund" || form === "refund_received"
                    ? amount.trim() || null
                    : null,
                )
              }
            >
              Save
            </OnlineButton>
            <OnlineButton
              variant="ghost"
              disabled={pending}
              onClick={() => setForm(null)}
            >
              Cancel
            </OnlineButton>
          </div>
        </div>
      ) : shown.length ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap gap-2">
            {shown.map((step, n) => (
              <OnlineButton
                key={step}
                size="sm"
                variant={
                  SIDE_STEPS.has(step)
                    ? "ghost"
                    : step === "cancel_order"
                      ? "outline"
                      : n === 0
                        ? "default"
                        : "outline"
                }
                disabled={pending}
                onClick={() => click(step)}
              >
                {RETURN_STEP_LABELS[step]}
              </OnlineButton>
            ))}
          </div>
          {more.length ? (
            <details className="group">
              <summary className="w-fit cursor-pointer text-sm text-muted-foreground hover:text-foreground">
                More options
              </summary>
              <div className="mt-2 flex flex-wrap gap-2">
                {more.map((step) => (
                  <OnlineButton
                    key={step}
                    size="sm"
                    variant={SIDE_STEPS.has(step) ? "ghost" : "outline"}
                    disabled={pending}
                    onClick={() => click(step)}
                  >
                    {RETURN_STEP_LABELS[step]}
                  </OnlineButton>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
