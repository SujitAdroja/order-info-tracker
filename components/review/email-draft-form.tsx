"use client";

import { createFromEmailAction } from "@/app/actions/review";
import { PurchaseForm } from "@/components/purchases/purchase-form";
import type { StoreOption } from "@/lib/purchases/service";
import type { PurchaseFormValues } from "@/lib/purchases/form-values";

/** "Add as new order" from Review: the email's details, editable, then saved. */
export function EmailDraftForm({
  emailId,
  initial,
  stores,
  check,
}: {
  emailId: string;
  initial: PurchaseFormValues;
  stores: StoreOption[];
  check: string[];
}) {
  return (
    <PurchaseForm
      initial={initial}
      stores={stores}
      check={check}
      submitLabel="Save as new order"
      onSave={(values) => createFromEmailAction(emailId, values)}
    />
  );
}
