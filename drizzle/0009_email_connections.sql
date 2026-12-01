CREATE TABLE "email_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text DEFAULT 'gmail' NOT NULL,
	"provider_account_id" text NOT NULL,
	"email_address" text NOT NULL,
	"encrypted_access_token" "bytea",
	"encrypted_refresh_token" "bytea",
	"token_expires_at" timestamp with time zone,
	"scopes" text NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"sync_enabled" boolean DEFAULT false NOT NULL,
	"last_history_id" text,
	"last_synced_at" timestamp with time zone,
	"last_sync_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disconnected_at" timestamp with time zone,
	CONSTRAINT "email_connections_provider_check" CHECK (provider in ('gmail')),
	CONSTRAINT "email_connections_status_check" CHECK (status in ('connected', 'expired', 'revoked', 'disconnected'))
);
--> statement-breakpoint
CREATE TABLE "email_sync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"job_type" text NOT NULL,
	"selected_period" text,
	"date_from" date,
	"date_to" date,
	"status" text DEFAULT 'queued' NOT NULL,
	"total_candidates" integer DEFAULT 0 NOT NULL,
	"processed_count" integer DEFAULT 0 NOT NULL,
	"imported_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"review_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"next_page_token" text,
	"initial_history_id" text,
	"error_summary" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_sync_jobs_type_check" CHECK (job_type in ('historical', 'incremental')),
	CONSTRAINT "email_sync_jobs_period_check" CHECK (selected_period is null or selected_period in ('6_months', 'all')),
	CONSTRAINT "email_sync_jobs_status_check" CHECK (status in ('queued', 'running', 'completed', 'partially_completed', 'failed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD COLUMN "source" text DEFAULT 'forward' NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD COLUMN "sync_job_id" uuid;--> statement-breakpoint
ALTER TABLE "email_connections" ADD CONSTRAINT "email_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_sync_jobs" ADD CONSTRAINT "email_sync_jobs_connection_id_email_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."email_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_sync_jobs" ADD CONSTRAINT "email_sync_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_connections_one_active_idx" ON "email_connections" USING btree ("user_id") WHERE "email_connections"."disconnected_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "email_sync_jobs_one_active_idx" ON "email_sync_jobs" USING btree ("connection_id") WHERE "email_sync_jobs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "email_sync_jobs_user_id_idx" ON "email_sync_jobs" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_sync_job_id_email_sync_jobs_id_fk" FOREIGN KEY ("sync_job_id") REFERENCES "public"."email_sync_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_emails_sync_job_id_idx" ON "inbound_emails" USING btree ("sync_job_id") WHERE "inbound_emails"."sync_job_id" is not null;--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_source_check" CHECK (source in ('forward', 'gmail'));