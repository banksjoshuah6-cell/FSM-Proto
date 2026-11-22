ALTER TABLE "deficiencies" ADD COLUMN "proposed_parts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "deficiencies" ADD COLUMN "estimated_labor_minutes" integer;