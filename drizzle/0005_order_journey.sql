ALTER TABLE "purchases" DROP CONSTRAINT "purchases_return_window_source_check";--> statement-breakpoint
ALTER TABLE "reminders" DROP CONSTRAINT "reminders_kind_check";--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "return_type" text;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "return_stage" text;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "return_requested_on" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "pickup_on" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "picked_up_on" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "refund_started_on" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "refund_expected_by" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "refund_received_on" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "refund_amount" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "replacement_shipped_on" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "replacement_delivered_on" date;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "shipped_on" date;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "out_for_delivery_on" date;--> statement-breakpoint
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_return_type_check" CHECK (return_type is null or return_type in ('refund', 'replacement'));--> statement-breakpoint
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_return_stage_check" CHECK (return_stage is null or return_stage in ('requested', 'pickup_scheduled', 'picked_up', 'refund_started', 'refunded', 'replacement_shipped', 'replaced'));--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_return_window_source_check" CHECK (return_window_source is null or return_window_source in ('user', 'email', 'category', 'store', 'default'));--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_kind_check" CHECK (kind in ('return', 'warranty', 'claim_followup', 'review_needed', 'delivery_check', 'pickup_check', 'refund_check'));