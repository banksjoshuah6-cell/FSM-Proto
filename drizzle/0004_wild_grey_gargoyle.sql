CREATE TYPE "public"."visit_outcome" AS ENUM('resolved', 'follow_up_needed', 'parts_needed', 'no_access', 'customer_declined');--> statement-breakpoint
CREATE TYPE "public"."visit_status" AS ENUM('unassigned', 'scheduled', 'dispatched', 'accepted', 'traveling', 'on_site', 'paused', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."work_order_priority" AS ENUM('emergency', 'urgent', 'standard', 'scheduled');--> statement-breakpoint
CREATE TYPE "public"."work_order_status" AS ENUM('new', 'scheduled', 'in_progress', 'awaiting_parts', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"technician_id" uuid,
	"seq" integer DEFAULT 1 NOT NULL,
	"status" "visit_status" DEFAULT 'unassigned' NOT NULL,
	"scheduled_date" date,
	"start_minute" integer,
	"duration_minutes" integer DEFAULT 120 NOT NULL,
	"arrival_window_minutes" integer DEFAULT 60 NOT NULL,
	"dispatched_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"travel_started_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"outcome" "visit_outcome",
	"work_performed" text DEFAULT '' NOT NULL,
	"recommendations" text DEFAULT '' NOT NULL,
	"internal_notes" text DEFAULT '' NOT NULL,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"assigned_by_user_id" uuid,
	"assigned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"customer_id" uuid,
	"location_id" uuid,
	"asset_id" uuid,
	"trade_id" uuid,
	"title" text NOT NULL,
	"reported_problem" text DEFAULT '' NOT NULL,
	"priority" "work_order_priority" DEFAULT 'standard' NOT NULL,
	"status" "work_order_status" DEFAULT 'new' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"po_number" text DEFAULT '' NOT NULL,
	"nte_cents" integer,
	"requested_by_name" text DEFAULT '' NOT NULL,
	"requested_by_phone" text DEFAULT '' NOT NULL,
	"promised_by" timestamp with time zone,
	"opened_on" date NOT NULL,
	"closed_at" timestamp with time zone,
	"needs_review" boolean DEFAULT false NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_technician_id_technicians_id_fk" FOREIGN KEY ("technician_id") REFERENCES "public"."technicians"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_assigned_by_user_id_users_id_fk" FOREIGN KEY ("assigned_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "visits_board_idx" ON "visits" USING btree ("organization_id","scheduled_date","technician_id","start_minute");--> statement-breakpoint
CREATE INDEX "visits_tech_day_idx" ON "visits" USING btree ("technician_id","scheduled_date");--> statement-breakpoint
CREATE INDEX "visits_wo_idx" ON "visits" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "visits_org_status_idx" ON "visits" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "work_orders_org_number_uq" ON "work_orders" USING btree ("organization_id","number");--> statement-breakpoint
CREATE INDEX "work_orders_org_status_idx" ON "work_orders" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "work_orders_customer_idx" ON "work_orders" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "work_orders_location_idx" ON "work_orders" USING btree ("location_id");