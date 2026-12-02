CREATE TYPE "public"."stock_location_kind" AS ENUM('warehouse', 'van');--> statement-breakpoint
CREATE TYPE "public"."stock_move_reason" AS ENUM('receipt', 'transfer', 'consumption', 'correction', 'adjustment');--> statement-breakpoint
CREATE TABLE "stock_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "stock_location_kind" NOT NULL,
	"name" text NOT NULL,
	"technician_id" uuid,
	"location_id" uuid,
	"notes" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_locations_org_id_uq" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_location_id" uuid NOT NULL,
	"price_book_item_id" uuid NOT NULL,
	"quantity" double precision NOT NULL,
	"reason" "stock_move_reason" NOT NULL,
	"unit_cost_cents" integer,
	"visit_part_id" uuid,
	"transfer_group_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "price_book_items" ADD COLUMN "sku" text;--> statement-breakpoint
ALTER TABLE "price_book_items" ADD COLUMN "unit_cost_cents" integer;--> statement-breakpoint
ALTER TABLE "price_book_items" ADD COLUMN "stock_tracked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_technician_id_technicians_id_fk" FOREIGN KEY ("technician_id") REFERENCES "public"."technicians"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_stock_location_id_stock_locations_id_fk" FOREIGN KEY ("stock_location_id") REFERENCES "public"."stock_locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_price_book_item_id_price_book_items_id_fk" FOREIGN KEY ("price_book_item_id") REFERENCES "public"."price_book_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_visit_part_id_visit_parts_id_fk" FOREIGN KEY ("visit_part_id") REFERENCES "public"."visit_parts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_locations_org_name_uq" ON "stock_locations" USING btree ("organization_id","name");--> statement-breakpoint
CREATE INDEX "stock_locations_org_kind_idx" ON "stock_locations" USING btree ("organization_id","kind");--> statement-breakpoint
CREATE INDEX "stock_movements_balance_idx" ON "stock_movements" USING btree ("organization_id","stock_location_id","price_book_item_id");--> statement-breakpoint
CREATE INDEX "stock_movements_item_idx" ON "stock_movements" USING btree ("organization_id","price_book_item_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movements_visit_part_idx" ON "stock_movements" USING btree ("visit_part_id");--> statement-breakpoint
ALTER TABLE "visit_parts" ADD CONSTRAINT "visit_parts_org_id_uq" UNIQUE("organization_id","id");