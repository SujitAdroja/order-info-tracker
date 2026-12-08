CREATE TABLE "email_ai_shadow" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inbound_email_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"ms" integer NOT NULL,
	"error_code" text,
	"ai_category" text,
	"ai_confidence" real,
	"ai_outcome" text,
	"ai_order_count" smallint,
	"rules_type" text NOT NULL,
	"rules_outcome" text NOT NULL,
	"ai_found_order_number" boolean,
	"rules_found_order_number" boolean NOT NULL,
	"order_number_agrees" boolean,
	"total_agrees" boolean,
	CONSTRAINT "email_ai_shadow_inbound_email_id_unique" UNIQUE("inbound_email_id"),
	CONSTRAINT "email_ai_shadow_ai_outcome_check" CHECK (ai_outcome is null or ai_outcome in ('ignore', 'process', 'review')),
	CONSTRAINT "email_ai_shadow_rules_outcome_check" CHECK (rules_outcome in ('ignore', 'process', 'review'))
);
--> statement-breakpoint
ALTER TABLE "email_ai_shadow" ADD CONSTRAINT "email_ai_shadow_inbound_email_id_inbound_emails_id_fk" FOREIGN KEY ("inbound_email_id") REFERENCES "public"."inbound_emails"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_ai_shadow_created_at_idx" ON "email_ai_shadow" USING btree ("created_at");