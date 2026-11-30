import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { EmailDraftForm } from "@/components/review/email-draft-form";
import { todayInTimeZone } from "@/lib/dates";
import { getReviewEmail } from "@/lib/ingest/review";
import { newPurchaseValues } from "@/lib/purchases/form-values";
import { listStoreOptions } from "@/lib/purchases/service";
import { getCurrentUser } from "@/lib/session";
import { orderToDraft } from "@/lib/uploads/drafts";

export const metadata: Metadata = { title: "Add order from email" };

export default function ReviewEmailPage({ params }: PageProps<"/review/[id]">) {
  return (
    <div className="grid gap-6">
      <Suspense
        fallback={
          <div
            aria-busy="true"
            className="h-96 animate-pulse rounded-xl bg-muted"
          />
        }
      >
        <ReviewEmailContent params={params} />
      </Suspense>
    </div>
  );
}

async function ReviewEmailContent({
  params,
}: {
  params: PageProps<"/review/[id]">["params"];
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const user = await getCurrentUser();
  const [email, stores] = await Promise.all([
    getReviewEmail(user, id),
    listStoreOptions(),
  ]);
  if (!email) notFound();

  // What we read, ready to check and edit; blank if nothing could be read.
  const order = email.data?.reviews[0]?.order;
  const draft = order
    ? orderToDraft(order, {
        key: email.id,
        storeName: email.data!.storeName,
        currencyFallback: user.defaultCurrency,
      })
    : null;
  const initial =
    draft?.values ??
    newPurchaseValues(todayInTimeZone(user.timezone), user.defaultCurrency);
  if (!initial.orderDate && email.data?.emailDate) {
    initial.orderDate = email.data.emailDate;
  }

  return (
    <>
      <div className="grid gap-2">
        <Link
          href="/dashboard?tab=review"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← Review
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          Add as a new order
        </h1>
        <p className="text-sm text-muted-foreground">
          We filled in what we read from the email
          {email.data ? ` from ${email.data.storeName}` : ""}. Check it and
          save.
        </p>
      </div>
      <EmailDraftForm
        emailId={email.id}
        initial={initial}
        stores={stores}
        check={draft ? [...draft.missing, ...draft.check] : []}
      />
    </>
  );
}
