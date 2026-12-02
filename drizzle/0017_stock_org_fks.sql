-- Composite tenancy foreign keys for the stock tables.
--
-- Same treatment as drizzle/0012_composite_org_fks.sql, which this extends: the
-- five keys between the stock tables and the rest of the organization-scoped
-- schema become (organization_id, <column>) REFERENCES parent (organization_id,
-- id), so a movement cannot be posted against another company's van, another
-- company's part, or another company's job line however wrong the query is.
--
-- Three of the five null the pointer when the parent goes and use the column
-- list to do it: a plain ON DELETE SET NULL would null organization_id too,
-- which is NOT NULL, and would fail at delete time rather than here. The two
-- NOT NULL pointers on stock_movements cascade, because a movement has no
-- meaning without the van it moved to or the part it moved.
--
-- No pre-flight check, unlike 0012. These tables are created empty by
-- 0016_stock.sql in the same deploy, so no existing row can already be pointing
-- across organizations.
--
-- Requires PostgreSQL 15 or newer, for ON DELETE SET NULL (column_list).
ALTER TABLE "stock_locations" DROP CONSTRAINT IF EXISTS "stock_locations_technician_id_technicians_id_fk";
--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_technician_id_technicians_id_fk"
  FOREIGN KEY ("organization_id", "technician_id") REFERENCES "technicians" ("organization_id", "id")
  ON DELETE SET NULL (technician_id);
--> statement-breakpoint
ALTER TABLE "stock_locations" DROP CONSTRAINT IF EXISTS "stock_locations_location_id_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_location_id_locations_id_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations" ("organization_id", "id")
  ON DELETE SET NULL (location_id);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_visit_part_id_visit_parts_id_fk";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_visit_part_id_visit_parts_id_fk"
  FOREIGN KEY ("organization_id", "visit_part_id") REFERENCES "visit_parts" ("organization_id", "id")
  ON DELETE SET NULL (visit_part_id);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_stock_location_id_stock_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_stock_location_id_stock_locations_id_fk"
  FOREIGN KEY ("organization_id", "stock_location_id") REFERENCES "stock_locations" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_price_book_item_id_price_book_items_id_fk";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_price_book_item_id_price_book_items_id_fk"
  FOREIGN KEY ("organization_id", "price_book_item_id") REFERENCES "price_book_items" ("organization_id", "id")
  ON DELETE CASCADE;
