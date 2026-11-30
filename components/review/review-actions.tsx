"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { attachEmailAction, ignoreEmailAction } from "@/app/actions/review";
import { OnlineButton } from "@/components/pwa/online-button";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

export type CandidateOption = { id: string; label: string };

/**
 * What the user can do with an email under Review: attach it to one of
 * their orders, add it as a new order (prefilled, editable), or ignore it.
 */
export function ReviewActions({
  emailId,
  candidates,
  canRead,
}: {
  emailId: string;
  candidates: CandidateOption[];
  /** We read something from it: attaching and prefilling are possible. */
  canRead: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState(candidates[0]?.id ?? "");

  const attach = () =>
    startTransition(async () => {
      const res = await attachEmailAction(emailId, target);
      if (res.ok) toast.success("Added to that order.");
      else toast.error(res.error);
    });
  const ignore = () =>
    startTransition(async () => {
      const res = await ignoreEmailAction(emailId);
      if (res.ok) toast.success("Ignored. We've deleted what we read.");
      else toast.error(res.error);
    });

  return (
    <div className="grid gap-3">
      {canRead && candidates.length ? (
        <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="grid gap-2">
            <Label htmlFor={`target-${emailId}`}>It&apos;s about</Label>
            <select
              id={`target-${emailId}`}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
            >
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <OnlineButton disabled={pending || !target} onClick={attach}>
            Add to this order
          </OnlineButton>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Link
          href={canRead ? `/review/${emailId}` : "/add"}
          className={buttonVariants({
            variant: canRead && candidates.length ? "outline" : "default",
            size: "sm",
          })}
        >
          {canRead ? "Add as new order" : "Add the details by hand"}
        </Link>
        <OnlineButton
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={ignore}
        >
          Ignore
        </OnlineButton>
      </div>
    </div>
  );
}
