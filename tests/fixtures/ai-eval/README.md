# AI email evaluation set (synthetic)

Labelled test emails for `scripts/eval-email-ai.ts` (Phase 7D). **Everything here is
made up:** names, order numbers, amounts and addresses are fake, written to look like
real store emails. Real emails never go in this folder: label your own in the
git-ignored `.eval-private/` folder instead, and run those against Claude only, never
the NVIDIA trial (`docs/AI_EMAIL_UNDERSTANDING_PLAN.md` §2).

Each file is a JSON array of cases:

```jsonc
{
  "id": "kebab-case-id",
  "note": "what makes this case tricky",
  "from": "store@example.com",
  "subject": "…",
  "date": "2026-11-20T10:15:00+05:30",
  "text": "plain-text body",
  "expect": {
    "category": "ORDER_CONFIRMATION", // or a list when borderline
    "outcome": "process", // ignore | process | review (or a list)
    "orders": [
      {
        "order_number": "…",
        "total_amount": 1299,
        "currency": "INR",
        "item_count": 1,
        "out_for_delivery": false,
        "refund_completed": false,
      },
    ],
  },
}
```

`outcome` is what the app should do: **ignore** it, **process** it (send it to the order
engine, which still decides matching), or put it in **review**. Order fields are only
scored when listed. Check the set with `npx tsx scripts/eval-email-ai.ts` (no `--yes`,
no AI calls).
