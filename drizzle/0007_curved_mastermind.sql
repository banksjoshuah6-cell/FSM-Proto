CREATE TYPE "public"."visit_hold_reason" AS ENUM('awaiting_parts', 'awaiting_customer', 'awaiting_access', 'awaiting_schedule', 'other');--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "hold_reason" "visit_hold_reason";--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "hold_note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "held_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_held_by_user_id_users_id_fk" FOREIGN KEY ("held_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;