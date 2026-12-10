# How KeepTrack works, step by step

Three charts: the whole app, how one email is read, and what happens to an item after delivery. State as of 10 Dec 2026.

## 1. The whole app

```mermaid
flowchart TD
  A1["Gmail connected<br/>(import, or check every 10 min if on)"] --> Q
  A2["Email forwarded<br/>(by hand or Gmail filter)"] --> Q
  A3["Screenshot or PDF"] --> D["Editable draft<br/>you check and save"]
  A4["Typed in by hand"] --> P

  Q["Email queued"] --> R["Read the email<br/>(chart 2)"]
  R -->|"clear"| P[("Order created or updated")]
  R -->|"not sure"| V["Review tab<br/>you decide"]
  R -->|"not an order"| X["Ignored"]
  V -->|"add to an order, or as new"| P
  V -->|"ignore"| X
  D --> P

  P --> C["Work out the status,<br/>return deadline and reminders"]
  C --> B["Dashboard<br/>On the way, Delivered,<br/>Returns and refunds, History"]
  C --> N["Reminder due<br/>(checked every 15 min)"]
  N --> S["Push notification,<br/>or email if push can't be delivered"]
  B --> U["You tap a button<br/>delivered, keep, return, refunded"]
  S --> U
  U --> P

  classDef you fill:#fde68a,stroke:#b45309,color:#1f2937
  classDef order fill:#bbf7d0,stroke:#15803d,color:#1f2937
  class D,V,U you
  class P order
```

Yellow steps need you. Green is the saved order.

## 2. How one email is read

```mermaid
flowchart TD
  S["Take the next email"] --> T["Turn it into plain text,<br/>remove the forwarding wrapper"]
  T --> G{"Gmail forwarding<br/>confirmation?"}
  G -->|"yes"| G1["Show the code or link in Setup"]
  G -->|"no"| W["Add PDF text,<br/>find the store from the sender"]
  W --> K{"Sender never tracked?<br/>tickets, travel, food, newsletters"}
  K -->|"yes"| X["Ignored"]
  K -->|"no"| C["Rules decide the type<br/>order, shipped, delivered,<br/>cancelled, return, refund"]
  C -.->|"shadow mode"| AI["AI reads it too,<br/>only records its answer"]
  C --> O{"About an order?"}
  O -->|"no"| X
  O -->|"yes"| E["Rules read order number,<br/>items, total and dates"]
  E --> M{"Which saved order<br/>from this store fits?"}
  M -->|"exactly one"| U[("Update that order")]
  M -->|"several"| V["Review tab"]
  M -->|"none"| N{"Cancel, return<br/>or refund email?"}
  N -->|"yes"| V
  N -->|"no"| I{"Has a number, items,<br/>or total and date?"}
  I -->|"yes"| NEW[("Create a new order")]
  I -->|"no"| V
  G1 --> Z["Delete the raw email"]
  U --> Z
  NEW --> Z
  V --> Z
  X --> Z

  classDef you fill:#fde68a,stroke:#b45309,color:#1f2937
  classDef order fill:#bbf7d0,stroke:#15803d,color:#1f2937
  class V you
  class U,NEW order
```

- **Matching:** the same store and order number come first, even if the store name is written differently ("Urbano Fashion" and "urbanofashion.com"). Without a number match, it compares the date and total, or the item name.
- **Return emails:** "request received", "out for pickup" and "picked up" move the return to that step. Only an email about the money itself starts or finishes the refund.
- **Review:** what was read is kept encrypted for up to 30 days, so you can still decide after the raw email is gone.
- **If reading fails:** it retries after about 5 minutes, 30 minutes and 2 hours, then goes to Review.
- **AI:** in shadow mode the dotted step changes nothing. In live mode the AI's reading would be used, with the rules as the fallback.

## 3. An item after delivery

```mermaid
flowchart TD
  D["Delivered<br/>return window open"] --> R["Reminders 3 days before,<br/>1 day before and on the last day"]
  R --> Q{"Keep or send back?"}
  Q -->|"keep"| K["Kept"]
  Q -->|"no answer"| E["Return window closes"]
  Q -->|"return"| A["Return requested"]
  A --> B["Pickup scheduled"]
  B --> P["Picked up"]
  P -->|"refund"| F["Refund started<br/>expected within 7 days"]
  F --> G["Refund received"]
  P -->|"replacement"| H["Replacement shipped"]
  H --> J["Replacement delivered<br/>new return window"]
  A -->|"called off"| L["Back in use"]
  B -->|"called off"| L

  classDef you fill:#fde68a,stroke:#b45309,color:#1f2937
  classDef done fill:#bbf7d0,stroke:#15803d,color:#1f2937
  class Q you
  class K,G,J done
```

You move an item along with buttons, and store emails can move it too. Steps can be skipped, and Undo resets the return. If the store rejects a return, the item also goes back in use.

## Scheduled jobs

| Job                   | Runs         | What it does                                                       |
| --------------------- | ------------ | ------------------------------------------------------------------ |
| `/api/cron/retry`     | every 5 min  | Reads emails that are waiting or failed                            |
| `/api/cron/gmail`     | every 10 min | Continues imports and checks Gmail for new order emails            |
| `/api/cron/reminders` | every 15 min | Sends due reminders, never between 22:00 and 08:00                 |
| `/api/cron/cleanup`   | daily        | Deletes leftover raw emails and old Review data, updates deadlines |

## Where it is in the code

| Step                      | File                                                         |
| ------------------------- | ------------------------------------------------------------ |
| Receive a forwarded email | `lib/ingest/receive.ts`                                      |
| Gmail import and sync     | `lib/email-connections/`                                     |
| Read an email             | `lib/ingest/process.ts`, `classify.ts`, `generic-extract.ts` |
| Match and save the order  | `lib/ingest/merge.ts`, `upsert.ts`                           |
| Review actions            | `lib/ingest/review.ts`                                       |
| Return and refund steps   | `lib/purchases/journey.ts`                                   |
| Deadlines and reminders   | `lib/deadlines/compute.ts`, `lib/reminders/`                 |
