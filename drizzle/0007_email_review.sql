ALTER TABLE "inbound_emails" ADD COLUMN "review_data" "bytea";--> statement-breakpoint
-- Review is for emails only now: an email that already made a purchase is
-- done (the purchase shows its own uncertain fields).
UPDATE "inbound_emails" SET "status" = 'parsed', "review_reason" = NULL
WHERE "status" = 'needs_review' AND "purchase_id" IS NOT NULL;--> statement-breakpoint
-- Older reasons (processing_failed, image_only, …) all meant "couldn't read it".
UPDATE "inbound_emails" SET "review_reason" = 'critical_extraction_failure'
WHERE "review_reason" IS NOT NULL
  AND "review_reason" NOT IN ('unmatched_order', 'ambiguous_order_match', 'insufficient_order_identity', 'critical_extraction_failure');--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_review_reason_check" CHECK (review_reason is null or review_reason in ('unmatched_order', 'ambiguous_order_match', 'insufficient_order_identity', 'critical_extraction_failure'));
--> statement-breakpoint
-- Purchases keep only real gaps as flags (no item names, low confidence,
-- image-only); reading being unavailable, the window or the date being
-- estimated are not reasons to ask.
UPDATE "purchases" SET
  "review_reasons" = array_remove(array_remove(array_remove(array_remove("review_reasons",
    'llm_unavailable'), 'llm_cap_reached'), 'unknown_return_window'), 'missing_order_date')
WHERE "review_reasons" && ARRAY['llm_unavailable', 'llm_cap_reached', 'unknown_return_window', 'missing_order_date']::text[];--> statement-breakpoint
UPDATE "purchases" SET "needs_review" = false
WHERE "needs_review" = true AND cardinality("review_reasons") = 0;
