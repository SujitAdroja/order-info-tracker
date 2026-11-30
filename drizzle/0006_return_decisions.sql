ALTER TABLE "purchase_items" DROP CONSTRAINT "purchase_items_return_stage_check";--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "return_closed_on" date;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "order_date_estimated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_return_stage_check" CHECK (return_stage is null or return_stage in ('requested', 'pickup_scheduled', 'picked_up', 'refund_started', 'refunded', 'replacement_shipped', 'replaced', 'rejected', 'cancelled'));--> statement-breakpoint
-- Asking for a return is not a return: items still with the user (or a
-- replacement on its way) are undecided again. Older returned items have no
-- return stage and are left exactly as they were.
UPDATE "purchase_items" SET "item_status" = 'active'
WHERE "item_status" = 'returned' AND "return_stage" IS NOT NULL
  AND NOT ("return_type" = 'refund' AND "return_stage" IN ('picked_up', 'refund_started', 'refunded'));--> statement-breakpoint
UPDATE "purchases" p SET "status" = 'active'
WHERE p."status" = 'returned'
  AND EXISTS (SELECT 1 FROM "purchase_items" i WHERE i."purchase_id" = p."id" AND i."item_status" = 'active');--> statement-breakpoint
-- Orders that had no order date in the email: the date is an estimate, not a review.
UPDATE "purchases" SET "order_date_estimated" = true
WHERE 'missing_order_date' = ANY("review_reasons");
