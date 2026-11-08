--> Reordered by hand from drizzle-kit's output.
--> As generated, `DROP TABLE "service_records" CASCADE` removed the foreign
--> key on deficiencies, and the following ALTER then failed trying to drop a
--> constraint that was already gone. The dependent column goes first.
ALTER TABLE "deficiencies" DROP CONSTRAINT IF EXISTS "deficiencies_resolved_record_id_service_records_id_fk";--> statement-breakpoint
ALTER TABLE "deficiencies" DROP COLUMN IF EXISTS "resolved_record_id";--> statement-breakpoint
DROP TABLE IF EXISTS "line_items" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "savings_entries" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "service_records" CASCADE;--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "subscription_cost_cents";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."record_kind";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."record_status";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."savings_type";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."warranty_claim_status";
