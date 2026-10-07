CREATE TYPE "public"."billing_cycle" AS ENUM('MONTHLY', 'YEARLY');--> statement-breakpoint
CREATE TYPE "public"."invoice_kind" AS ENUM('SUBSCRIPTION', 'ONE_OFF', 'USAGE');--> statement-breakpoint
CREATE TYPE "public"."invoice_status" AS ENUM('PENDING', 'PAID', 'OVERDUE', 'CANCELED', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELED');--> statement-breakpoint
CREATE TYPE "public"."webhook_event_status" AS ENUM('RECEIVED', 'PROCESSED', 'SKIPPED', 'FAILED');--> statement-breakpoint
CREATE TABLE "customers" (
	"account_id" text NOT NULL,
	"address" text NOT NULL,
	"address_number" text NOT NULL,
	"asaas_customer_id" text,
	"complement" text,
	"cpf_cnpj" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"email" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"postal_code" text NOT NULL,
	"province" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_account_id_unique" UNIQUE("account_id"),
	CONSTRAINT "customers_asaas_customer_id_unique" UNIQUE("asaas_customer_id")
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"account_id" text NOT NULL,
	"asaas_payment_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"bank_slip_url" text,
	"billing_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"description" text NOT NULL,
	"due_date" date NOT NULL,
	"fulfilled_at" timestamp with time zone,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_url" text,
	"kind" "invoice_kind" NOT NULL,
	"last_error" text,
	"metadata" jsonb,
	"paid_at" timestamp with time zone,
	"pix_expires_at" timestamp with time zone,
	"pix_payload" text,
	"pix_qr_base64" text,
	"status" "invoice_status" DEFAULT 'PENDING' NOT NULL,
	"total_cents" integer NOT NULL,
	CONSTRAINT "invoices_asaas_payment_id_unique" UNIQUE("asaas_payment_id")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"account_id" text NOT NULL,
	"asaas_subscription_id" text,
	"cancel_at" timestamp with time zone,
	"canceled_at" timestamp with time zone,
	"card_brand" text,
	"card_expiry" text,
	"card_last4" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"current_period_end" timestamp with time zone,
	"current_period_start" timestamp with time zone,
	"cycle" "billing_cycle" NOT NULL,
	"dunning_reminder_sent_at" timestamp with time zone,
	"encrypted_card_token" text,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"next_due_date" date,
	"past_due_since" timestamp with time zone,
	"plan_slug" text NOT NULL,
	"status" "subscription_status" NOT NULL,
	"suspended_at" timestamp with time zone,
	"trial_ends_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_account_id_unique" UNIQUE("account_id"),
	CONSTRAINT "subscriptions_asaas_subscription_id_unique" UNIQUE("asaas_subscription_id")
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"account_id" text,
	"asaas_event_id" text NOT NULL,
	"asaas_payment_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"event" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone,
	"status" "webhook_event_status" DEFAULT 'RECEIVED' NOT NULL
);
--> statement-breakpoint
CREATE INDEX "invoices_account_idx" ON "invoices" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "invoices_status_idx" ON "invoices" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_events_asaas_event_id_uq" ON "webhook_events" USING btree ("asaas_event_id");--> statement-breakpoint
CREATE INDEX "webhook_events_payment_idx" ON "webhook_events" USING btree ("asaas_payment_id");