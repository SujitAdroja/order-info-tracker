"use client";

import { CheckIcon, PackageCheckIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setOrderStageAction } from "@/app/actions/purchases";
import { postponeDeliveryAction } from "@/app/actions/returns";
import { OnlineButton } from "@/components/pwa/online-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatISODate, type ISODate } from "@/lib/dates";
import {
  ORDER_STAGE_LABELS,
  ORDER_STAGES,
  type OrderStage,
} from "@/lib/purchases/order-stage";
import { cn } from "@/lib/utils";

/**
 * Order tracking on the purchase page: Ordered → Shipped → Out for delivery
 * → Delivered. Emails move it forward automatically; these buttons let you
 * do it by hand. Marking delivered asks for the date (return windows count
 * from it).
 */
export function OrderProgress({
  purchaseId,
  stage,
  orderDate,
  shippedOn,
  outForDeliveryOn,
  expected,
  deliveredOn,
  today,
}: {
  purchaseId: string;
  stage: OrderStage;
  orderDate: ISODate;
  shippedOn: ISODate | null;
  outForDeliveryOn: ISODate | null;
  expected: ISODate | null;
  deliveredOn: ISODate | null;
  today: ISODate;
}) {
  const [pending, startTransition] = useTransition();
  const [picking, setPicking] = useState(false);
  const [date, setDate] = useState(
    expected && expected < today && expected >= orderDate ? expected : today,
  );
  const current = ORDER_STAGES.indexOf(stage);
  const stageDate: Record<OrderStage, ISODate | null> = {
    ordered: orderDate,
    shipped: shippedOn,
    out_for_delivery: outForDeliveryOn,
    delivered: deliveredOn,
  };

  const notYet = () =>
    startTransition(async () => {
      const res = await postponeDeliveryAction(purchaseId);
      if (res.ok) toast.success("Okay, we'll ask again in 2 days.");
      else toast.error(res.error);
    });
  const late = stage !== "delivered" && expected !== null && expected < today;

  const go = (next: OrderStage, deliveredDate: ISODate | null = null) =>
    startTransition(async () => {
      const res = await setOrderStageAction({
        purchaseId,
        stage: next,
        deliveredOn: deliveredDate,
      });
      if (res.ok) {
        setPicking(false);
        toast.success(
          next === "delivered"
            ? "Marked as delivered. Return window updated."
            : `Marked as ${ORDER_STAGE_LABELS[next].toLowerCase()}`,
        );
      } else {
        toast.error(res.error);
      }
    });

  // Delivered: one line is enough (the steps are in the order's history).
  if (stage === "delivered") {
    return (
      <div
        data-testid="order-progress"
        data-stage={stage}
        className="flex flex-wrap items-center justify-between gap-2 text-sm"
      >
        <span className="flex items-center gap-2">
          <span
            aria-hidden
            className="grid size-5 place-items-center rounded-full bg-primary text-primary-foreground"
          >
            <CheckIcon className="size-3" />
          </span>
          <span data-testid="order-eta">
            {deliveredOn
              ? `Delivered ${formatISODate(deliveredOn)}.`
              : "Delivered."}
          </span>
        </span>
        <OnlineButton
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => go("out_for_delivery")}
        >
          Not delivered yet?
        </OnlineButton>
      </div>
    );
  }

  return (
    <section
      aria-labelledby="order-progress"
      data-testid="order-progress"
      data-stage={stage}
      className="grid gap-4 rounded-xl border bg-card p-4"
    >
      <h2 id="order-progress" className="font-medium">
        Delivery
      </h2>

      <ol className="grid grid-cols-4 gap-1 text-center text-xs">
        {ORDER_STAGES.map((s, i) => {
          const done = i <= current;
          return (
            <li key={s} className="grid justify-items-center gap-1.5">
              <span
                aria-hidden
                className={cn(
                  "flex size-6 items-center justify-center rounded-full border text-[11px]",
                  done
                    ? "border-primary bg-primary text-primary-foreground"
                    : "bg-background text-muted-foreground",
                )}
              >
                {done ? <CheckIcon className="size-3.5" /> : i + 1}
              </span>
              <span
                className={cn(done ? "font-medium" : "text-muted-foreground")}
                aria-current={i === current ? "step" : undefined}
              >
                {ORDER_STAGE_LABELS[s]}
              </span>
              {done && stageDate[s] ? (
                <span className="text-[11px] text-muted-foreground">
                  {formatISODate(stageDate[s]!, "d MMM")}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>

      <p className="text-sm text-muted-foreground" data-testid="order-eta">
        {late
          ? `Expected ${formatISODate(expected!)} — running late? If it arrived, mark it delivered.`
          : expected
            ? `Expected around ${formatISODate(expected)}.`
            : "No delivery date yet. We'll ask you 5 days after ordering."}
      </p>

      {picking ? (
        <div className="grid gap-2 sm:grid-cols-[auto_1fr] sm:items-end">
          <div className="grid gap-2">
            <Label htmlFor="delivered-on">Delivered on</Label>
            <Input
              id="delivered-on"
              type="date"
              value={date}
              min={orderDate}
              max={today}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <OnlineButton
              disabled={pending || !date}
              onClick={() => go("delivered", date)}
            >
              Save
            </OnlineButton>
            <OnlineButton
              variant="ghost"
              disabled={pending}
              onClick={() => setPicking(false)}
            >
              Cancel
            </OnlineButton>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <OnlineButton disabled={pending} onClick={() => setPicking(true)}>
            <PackageCheckIcon aria-hidden />
            Mark as delivered
          </OnlineButton>
          {late ? (
            <OnlineButton variant="outline" disabled={pending} onClick={notYet}>
              Not yet
            </OnlineButton>
          ) : null}
          {stage === "ordered" ? (
            <OnlineButton
              variant="outline"
              disabled={pending}
              onClick={() => go("shipped")}
            >
              Mark as shipped
            </OnlineButton>
          ) : null}
          {stage === "ordered" || stage === "shipped" ? (
            <OnlineButton
              variant="outline"
              disabled={pending}
              onClick={() => go("out_for_delivery")}
            >
              Out for delivery
            </OnlineButton>
          ) : null}
        </div>
      )}
    </section>
  );
}
