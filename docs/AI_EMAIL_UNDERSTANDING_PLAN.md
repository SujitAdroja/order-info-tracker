# Phase 7: AI email understanding — implementation plan

Status and step-by-step progress: [`AI_EMAIL_PROGRESS.md`](AI_EMAIL_PROGRESS.md). Written 8 Dec 2026 from the owner's Phase 7 brief and a reading of the code as it stands (`main` at `21dccf7`).

**In one line:** the AI step KeepTrack already has (Claude, `lib/ingest/llm.ts`) becomes a provider-neutral "email understanding" step that classifies and extracts in one call. NVIDIA and Claude plug into it the same way. The order engine (`pickMatch` → `planMerge` → `applyOrder`) stays the only thing that decides what happens to a purchase.

---

## 1. What exists today (Phase 7A inspection)

### 1.1 Where AI runs now

`lib/ingest/process.ts`, step 6, runs **template → LLM → generic**:

1. Rules classify the email (`classifyEmail`: subject first, then the first 3,000 characters of the body).
2. A store template parses it if one matches and its result is complete.
3. Otherwise, if `ANTHROPIC_API_KEY` is set, **the LLM is tried for every email no template read** (not only when the generic reader fails). It is skipped for image-only emails and when the daily caps are reached.
4. Otherwise the generic reader (`genericExtract`) runs.

The LLM call (`lib/ingest/llm.ts`):

- **Model and SDK:** Claude through the official SDK (`@anthropic-ai/sdk` 1.14). It calls `messages.parse` with `zodOutputFormat(llmOutputSchema)` and `effort: "low"`. The model is `LLM_PARSE_MODEL` (default `claude-haiku-5-5`).
- **Limits:** a 20 s timeout and one SDK retry.
- **Input:** redacted text only (`redact.ts`), plus the sender domain, subject and email date.
- **Prompt safety:** the system prompt says the email is untrusted data, and the model has no tools.
- **Output:** `{ orders: [...] }` in the existing `ParsedOrder` shape. It is normalized (bad dates or currency become `null`, quantities are clamped, prices must not be negative), then validated by `parsedOrderSchema`.
- **Invalid output:** gets one more try, then `llm_invalid_output`.
- **Errors:**
  - `llm_timeout` and `llm_unavailable` (rate limit, 5xx, connection) are retryable. `process.ts` throws `RetryableError`, and `/api/cron/retry` tries again later.
  - Everything else is final and falls through to the generic reader.
- **Not an order:** if every order is `email_type: "other"` with no items, the email is **ignored** (`not_a_purchase`). A hand-forwarded one also sends the user a "not an order" notice.
- **Cost guard:** `reserveLlmParse` stamps `inbound_emails.llm_parsed_at`. Daily caps are `LLM_DAILY_USER_CAP` (30) and `LLM_DAILY_GLOBAL_CAP` (2,000), and the user is told once when their cap is hit.

**In production today `ANTHROPIC_API_KEY` is not set**, so the AI step is off and the generic reader handles everything templates don't.

### 1.2 Types the new work must reuse

| What                                                      | Where                  | Notes                                                                                                                                                                                                                                                            |
| --------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMAIL_TYPES`                                             | `lib/ingest/types.ts`  | `order_confirmation, shipped, delivered, cancelled, refund, return_initiated, invoice, gmail_verification, other`. Stored in `inbound_emails.email_type` (text).                                                                                                 |
| `ParsedOrder` / `parsedOrderSchema`                       | `lib/ingest/types.ts`  | The single input to the merge engine. Several orders per email are allowed (Amazon split orders).                                                                                                                                                                |
| `MergePlan`, `planMerge`, `pickMatch`, `hasOrderIdentity` | `lib/ingest/merge.ts`  | Pure decisions. An unmatched `cancelled`/`refund`/`return_initiated` email goes to Review (`unmatched_order`). An order with no identity goes to Review (`insufficient_order_identity`). Lifecycle steps never move backwards. User-edited fields are protected. |
| `applyOrder`                                              | `lib/ingest/upsert.ts` | Applies the plan, dedupes and recomputes deadlines.                                                                                                                                                                                                              |
| `EMAIL_REVIEW_REASONS`                                    | `lib/db/schema.ts`     | `unmatched_order, ambiguous_order_match, insufficient_order_identity, critical_extraction_failure`.                                                                                                                                                              |
| `ReviewReason` (soft flags)                               | `lib/ingest/merge.ts`  | Includes `low_confidence`, below `LOW_CONFIDENCE = 0.7`.                                                                                                                                                                                                         |

### 1.3 Brief versus reality: what changes in the plan

1. **The schema is an envelope around `ParsedOrder`, not a second purchase model.**
   - The brief's universal response becomes the _model-facing_ schema.
   - One pure function maps it to `ParsedOrder[]` plus a classification. Everything after that is unchanged.
   - `orders` stays an **array** because emails with several orders exist today, and the brief's single `order` would regress them.
2. **Categories map to the existing `EMAIL_TYPES`.** No new values are stored and no migration is needed (§3).
3. **One prompt and one schema for every provider**, replacing the Claude-only prompt in `llm.ts`.
4. **The Claude adapter keeps the SDK already installed.** No new dependency. NVIDIA uses `fetch` (OpenAI-compatible endpoint). No new package either.

---

## 2. ⚠️ Blocker found: NVIDIA's free API can't read real user emails

From the **NVIDIA API Trial Terms of Service** (read 8 Dec 2026):

- **§1.2 / §1.4:** access is "for limited trial purposes only and without use of the API Service or Generated Content in production". Production needs a paid subscription from NVIDIA or a service provider.
- **§2.6(a):** you must not submit "personal data (unless expressly permitted by an API Service)". Order emails contain names, addresses and phone numbers. Redaction removes most of this, but not all, for example names written in item notes.
- **§3.3(iv):** NVIDIA may use "User Content and Generated Content to improve NVIDIA products and services, including AI models".

KeepTrack's privacy policy promises email content is "never used to train AI models" and names Anthropic as the only AI processor.

**What this means for the build:**

| Use                                                                                                      | Allowed?                                                                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| NVIDIA trial on **synthetic or owner-made test emails** for local development and evaluation (7B, 7D)    | ✅ Yes, the purpose the trial exists for                                 |
| NVIDIA trial on **real users' emails** (production, shadow mode, Gmail imports)                          | ❌ No: against NVIDIA's terms and KeepTrack's privacy policy             |
| NVIDIA with a **paid subscription** whose terms allow production and personal data and rule out training | Possible later: needs those terms checked and the privacy policy updated |
| **Claude** (Anthropic commercial API) for real emails                                                    | ✅ Already disclosed in the privacy policy                               |

**How the code enforces it:** the provider config refuses NVIDIA when `VERCEL_ENV=production`, unless `NVIDIA_PRODUCTION_ALLOWED=true` is set. Only set that after the paid-terms check above. A misconfigured deploy then falls back to rules only and can't leak emails.

**Owner decision needed (before 7E, not before 7B):** for real emails, either (a) buy Claude API credit (production goes straight to Claude, NVIDIA stays a dev and eval tool), or (b) buy an NVIDIA subscription and update the privacy policy. Building 7B–7D is the same either way.

---

## 3. Classification and routing

The AI returns one of the brief's categories. A pure function maps it to the existing `email_type`, and the router decides where the email goes.

| AI category                                     | Stored `email_type`              | Routing (application code)                                                                                                                                                                                                                                                                                                                                                      | Change from today?                                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORDER_CONFIRMATION`                            | `order_confirmation`             | `planMerge`: create, or update the match. No identity → Review                                                                                                                                                                                                                                                                                                                  | No                                                                                                                                                                                                                     |
| `PAYMENT_CONFIRMATION`                          | `invoice`                        | **Match only.** Matched → fills missing amount and currency. Unmatched → ignored (`payment_unmatched`), not created and not Review (**owner decision, 8 Dec 2026**)                                                                                                                                                                                                             | **New**: today a payment email with items could create a purchase                                                                                                                                                      |
| `SHIPPING_UPDATE`                               | `shipped`                        | `planMerge` (create if new with identity, else advance)                                                                                                                                                                                                                                                                                                                         | No                                                                                                                                                                                                                     |
| `DELIVERY_UPDATE`                               | `delivered`                      | same                                                                                                                                                                                                                                                                                                                                                                            | No                                                                                                                                                                                                                     |
| `RETURN_UPDATE`                                 | `return_initiated`               | match. Unmatched → Review `unmatched_order`                                                                                                                                                                                                                                                                                                                                     | No                                                                                                                                                                                                                     |
| `REFUND_UPDATE`                                 | `refund`                         | same, plus `refundCompleted` detection                                                                                                                                                                                                                                                                                                                                          | No                                                                                                                                                                                                                     |
| `CANCELLATION_UPDATE`                           | `cancelled`                      | same                                                                                                                                                                                                                                                                                                                                                                            | No                                                                                                                                                                                                                     |
| `INVOICE_OR_RECEIPT`                            | `invoice`                        | `planMerge` as today (an invoice can create)                                                                                                                                                                                                                                                                                                                                    | No (the brief's "existing only" would stop invoice-first stores; kept as today)                                                                                                                                        |
| `PROMOTIONAL`                                   | `other`                          | ignore `not_a_purchase` (a hand-forward gets the notice) **when the rules agree, or the AI's confidence is ≥ 0.9 (`AI_IGNORE_MIN_CONFIDENCE`) and the email has no order number** (guard added in 7D after a prompt-injection test talked the model into "PROMOTIONAL, 100 % sure"); otherwise the rules' reading carries on, so a real order email is never dropped on a guess | Safer than today (today any LLM "other" was ignored)                                                                                                                                                                   |
| `UNRELATED`                                     | `other`                          | same as `PROMOTIONAL`                                                                                                                                                                                                                                                                                                                                                           | same                                                                                                                                                                                                                   |
| `UNCERTAIN`                                     | stays as the rules classified it | if the rules saw an order type → generic reader → `planMerge`. If the rules saw `other` → **Review** (reason `insufficient_order_identity`, `error_code = ai_uncertain`) _if it looks order-related_ (`is_order_related: true`), else ignore                                                                                                                                    | **New** path. _Correction found in 7C:_ `review_reason` has a database check constraint, so a new reason would need a migration. The existing reason is reused instead and `error_code` (free text) tells these apart. |
| _(any order category, but no orders extracted)_ | the category's type              | the rule-based reader runs with the AI's type, then `planMerge` (usually Review for lack of identity)                                                                                                                                                                                                                                                                           | New: an order email the AI couldn't detail is never ignored                                                                                                                                                            |

Rules that stay authoritative whatever the AI says:

- The category never establishes _which_ purchase it is. Only `pickMatch` does, using the order number, items, amount and dates.
- Unmatched or ambiguous return, refund and cancel emails go to Review. So does an email with no identity.
- `planUpdate` never moves the lifecycle backwards and never overwrites `userEditedFields`.
- Idempotency is unchanged: one `inbound_emails` row per provider message, and `claim()` prevents processing twice.

### Confidence

- `classification.confidence` is checked against the existing `LOW_CONFIDENCE = 0.7` (soft `low_confidence` flag). That reuses the current behaviour.
- The brief's 0.90 and 0.65 bands are **calibrated in 7D** from the labelled set, then set in one constant.
- Confidence never bypasses matching or identity checks.

### When AI runs (unchanged rules-first order)

This is the same trigger as today: no complete template result, not image-only, and under the caps.

**Not** added in this phase: calling AI only when the generic reader fails. Today's trigger already skips the AI for known templates, and a "generic first" gate needs a confidence score from `genericExtract` that doesn't exist yet. That's noted as a 7D option, measured on the labelled set before any switch.

---

## 4. Universal response schema (model-facing)

All keys use snake_case. Missing values are `null`, never guessed. Dates are `YYYY-MM-DD`, currency is ISO 4217, amounts are numbers, and enum values are closed. It is defined in `lib/ingest/ai/schema.ts` with Zod 4, and the JSON Schema sent to providers comes from `z.toJSONSchema`.

```jsonc
{
  "classification": {
    "category": "SHIPPING_UPDATE", // closed enum, §3
    "is_order_related": true,
    "confidence": 0.97, // 0..1
  },
  "merchant": { "name": "Amazon", "domain": "amazon.in" }, // both nullable
  "orders": [
    // 0..n; usually 1
    {
      "order_number": "123-4567890-1234567",
      "order_date": null,
      "currency": "INR",
      "total_amount": null,
      "items": [
        {
          "name": "…",
          "quantity": 1,
          "unit_price": 499,
          "category": "electronics", // existing CATEGORIES
          "serial_number": null,
          "warranty_months": null,
          "non_returnable": false,
        },
      ],
      "return_window_days_stated": null,
      "seller_name": null,
      "shipment": {
        "status": "SHIPPED", // ORDERED | SHIPPED | OUT_FOR_DELIVERY | DELIVERED | null
        "carrier": null,
        "tracking_number": null,
        "estimated_delivery": "2026-12-10",
        "delivered_on": null,
      },
      "return": { "status": "REQUESTED" }, // REQUESTED | PICKUP_SCHEDULED | PICKED_UP | RECEIVED | REJECTED | null
      "refund": { "status": null, "amount": null }, // INITIATED | COMPLETED | null
    },
  ],
  "extraction": { "missing_fields": ["order_date"], "requires_review": false },
}
```

**Mapping to `ParsedOrder`** (`toParsedOrders`, pure and unit tested):

- `order_number` → `external_order_id`, and `merchant.name` → `store_name`.
- `shipment.delivered_on` → `delivery_date`, and `shipment.estimated_delivery` → `expected_delivery_date`.
- `classification.confidence` → `confidence`.
- `category` → `email_type` (§3).
- `shipment.status = OUT_FOR_DELIVERY` → `outForDelivery`, and `refund.status = COMPLETED` → `refundCompleted`. Both feed the existing flags `process.ts` already passes to `applyOrder`, instead of the regex check, when they come from the AI.
- The same normalization as today runs afterwards: invalid dates or currency become `null`, quantities are clamped, and the result is validated by `parsedOrderSchema`.

`carrier` and `tracking_number` are validated but not stored. No column exists, and adding one is out of scope (no migration). They're kept in the schema so a later tracking feature needs no prompt change.

**Evidence ("preserve source evidence where practical"):** not in v1. It roughly doubles output tokens, and the merge engine doesn't use it. The 7D evaluation compares extracted values with labelled ground truth instead.

---

## 5. Provider architecture

```text
lib/ingest/ai/
  types.ts            EmailAIProvider interface, input/result types, error codes
  schema.ts           category enum, model-facing Zod schema, toParsedOrders(), JSON Schema
  prompt.ts           the one system prompt + user-message builder (untrusted-data framing)
  understand-email.ts understandEmail(input, provider): call → validate → 1 retry on invalid
  provider-config.ts  emailAIProvider(): picks the provider from env, in one place
  providers/
    anthropic.ts      @anthropic-ai/sdk messages.parse + zodOutputFormat (moved from llm.ts)
    nvidia.ts         fetch POST {NVIDIA_BASE_URL}/chat/completions, response_format json_schema
```

```ts
interface EmailAIProvider {
  readonly name: "anthropic" | "nvidia";
  readonly model: string;
  understandEmail(input: EmailUnderstandingInput): Promise<ProviderResponse>;
}
// ProviderResponse = { output: unknown; refused: boolean }   (raw; validated by understandEmail)
// Errors are thrown as AIProviderError { code: LlmErrorCode; retryable: boolean; status?: number }
```

- **`provider-config.ts`:**
  - `EMAIL_AI_PROVIDER` = `anthropic | nvidia | none`.
  - If it's unset: Anthropic when `ANTHROPIC_API_KEY` is set, otherwise none. That's today's behaviour.
  - A missing key for the chosen provider gives none, with a log code.
  - NVIDIA is refused in production unless `NVIDIA_PRODUCTION_ALLOWED=true` (§2).
- **`llm.ts` stays as a thin wrapper.** `llmExtract()` calls `understandEmail` then `toParsedOrders`, so `process.ts` and existing tests barely change, and `ModelCall` stays for test injection.
- **NVIDIA adapter:**
  - Uses the OpenAI-compatible `POST /v1/chat/completions` at `https://integrate.api.nvidia.com/v1` (default `NVIDIA_BASE_URL`), with `Authorization: Bearer NVIDIA_API_KEY`.
  - Sends `response_format: { type: "json_schema", json_schema: { name, schema, strict: true } }` and `temperature: 0`.
  - Parses `choices[0].message.content` as JSON. A code fence is stripped if present.
  - `finish_reason: "length"` counts as invalid output.
  - Uses a 20 s `AbortController` timeout.
  - Error mapping: 401/403 → `llm_auth` (final, logged once); 429 and ≥500 → `llm_unavailable` (retryable); timeout → `llm_timeout`; anything else → `llm_error`.
  - **Structured-output support differs per NVIDIA model**, so the model ID is verified in 7B, and the validator catches anything that slips through. If the chosen model rejects `json_schema`, the adapter falls back to `json_object` plus the schema in the prompt, controlled by `NVIDIA_STRUCTURED_OUTPUT=json_schema|json_object` (default `json_object` since 7D, see the progress file).
- **Logging:** provider, model, latency in ms, category, validation result and outcome only. Never the prompt, body, subject or key. Existing tests check that no email details reach the logs; new logs are covered by the same test.

### Environment changes (`lib/env.ts`, `.env.example`; no secrets in the repo)

| Variable                                      | Default                               | Purpose                                                                                                                |
| --------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `EMAIL_AI_PROVIDER`                           | (unset → auto)                        | `anthropic`, `nvidia` or `none`                                                                                        |
| `ANTHROPIC_API_KEY`                           | —                                     | existing                                                                                                               |
| `LLM_PARSE_MODEL`                             | `claude-haiku-5-5`                    | existing; the Anthropic model (kept so production config doesn't change)                                               |
| `NVIDIA_API_KEY`                              | —                                     | NVIDIA API key (server only)                                                                                           |
| `NVIDIA_BASE_URL`                             | `https://integrate.api.nvidia.com/v1` |                                                                                                                        |
| `NVIDIA_MODEL`                                | — (required for NVIDIA)               | verified model ID                                                                                                      |
| `NVIDIA_STRUCTURED_OUTPUT`                    | `json_object`                         | 7D: `json_schema` (constrained decoding) made Nemotron loop to the token limit                                         |
| `NVIDIA_THINKING`                             | `off`                                 | `off` asks reasoning models not to think first (`chat_template_kwargs.enable_thinking=false`); `default` sends nothing |
| `NVIDIA_PRODUCTION_ALLOWED`                   | `false`                               | only after a paid NVIDIA plan's terms are checked (§2)                                                                 |
| `LLM_DAILY_USER_CAP` / `LLM_DAILY_GLOBAL_CAP` | 30 / 2000                             | existing, shared by both providers                                                                                     |

**Database:** no migration. `email_type` and `error_code` are free text. `review_reason` has a check constraint, so no new reason is added (see §3, `UNCERTAIN`).

---

## 6. Privacy and consent

- **Unchanged:** redaction before any AI call, raw email deleted after processing (at most 24 h), no logging of content, and the daily caps.
- **What is sent:** sender domain, subject, email date and the redacted body, capped as today. Quoted threads are already cut by `unwrapForward` and `capText`.
- **Privacy policy:** it already discloses Anthropic. If NVIDIA ever processes real emails (§2 option b), the policy and the "Automatic reading" wording must be updated first.
- **Opt-out:** today automatic reading is on when the key is set. The brief asks for a user setting. That is proposed for 7E as a Settings toggle, "Read emails no store template understands with AI", **on by default** to match today's behaviour and the disclosure. It needs one boolean column and so a migration, so it waits for the owner's approval in 7E.

---

## 7. Steps, files and tests

| Step   | Work                                                                                                                                                    | Files                                                                                                                                     | Tests                                                                                                                                                                                         | Changes behaviour?                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **7A** | Inspection, this plan, progress file                                                                                                                    | `docs/AI_EMAIL_UNDERSTANDING_PLAN.md`, `docs/AI_EMAIL_PROGRESS.md`                                                                        | —                                                                                                                                                                                             | No                                          |
| **7B** | Schema + mapping, prompt, provider interface, Anthropic adapter (moved), NVIDIA adapter, provider config, env                                           | `lib/ingest/ai/*`, `lib/env.ts`, `.env.example`                                                                                           | schema/mapping, NVIDIA adapter with mocked `fetch` (success, fence, malformed, 401, 429, 500, timeout, `length`), provider selection incl. production guard                                   | **No**: not wired into the pipeline yet     |
| **7C** | `llm.ts` → `understandEmail`; process uses `emailAIProvider()`; routing for PAYMENT / UNCERTAIN; AI-sourced out-for-delivery and refund-completed flags | `lib/ingest/llm.ts`, `lib/ingest/process.ts`, `lib/ingest/merge.ts` (payment match-only), `lib/db/schema.ts` (reason list), review labels | existing ingest tests unchanged; new: routing per category, AI-off fallback, AI error keeps rules result, retryable error, duplicate processing, user-edit protection, no backwards lifecycle | Yes: owner review before commit             |
| **7D** | Labelled set (synthetic fixtures + owner's own emails kept local), eval script, calibrate confidence, failure drills                                    | `tests/fixtures/ai-eval/`, `scripts/eval-email-ai.ts`, docs                                                                               | eval run is manual and explicit (costs money or uses trial quota); full regression suite                                                                                                      | No                                          |
| **7E** | Shadow mode (AI result logged as category plus field-match booleans only, outcome unchanged), then controlled enablement; optional Settings toggle      | `process.ts` (shadow flag `EMAIL_AI_SHADOW=true`), Settings                                                                               | shadow never changes outcomes                                                                                                                                                                 | Yes: needs the §2 decision + production env |
| **7F** | Claude evaluated on the same set; switch via `EMAIL_AI_PROVIDER`                                                                                        | config only                                                                                                                               | eval comparison                                                                                                                                                                               | Config only                                 |

**Eval dataset rule:** real emails never enter the repository. Fixtures in the repo are synthetic, written to look like real templates with fake names, numbers and addresses. The owner's own real emails can be labelled locally in a git-ignored folder (`.eval-private/`) and run against **Claude only**, never the NVIDIA trial (§2).

---

## 8. Out of scope (from the brief)

User-supplied API keys; AI writing to the database; AI order matching; AI return-policy decisions; per-store prompts; a chatbot or AI search; a new ingestion architecture; replacing the rule-based parser; fine-tuning; dashboard redesign. Also, from this plan: storing carrier and tracking numbers (no column), and source evidence (§4).

---

## 9. Open questions for the owner

1. **Production AI provider** (§2): buy Claude API credit, or an NVIDIA subscription with checked terms? Until then AI stays off in production, as it is today.
2. **Unmatched payment confirmations** (§3): ignore (proposed), or send them to Review?
3. **Opt-out setting** (§6): add the Settings toggle (one migration) in 7E, or keep "on when configured" with the existing disclosure?
4. **NVIDIA model:** the owner creates the NVIDIA API key on build.nvidia.com and picks a model. Prefer a mid-size instruct model with JSON-schema output; the 7B step verifies it with a single synthetic request.
