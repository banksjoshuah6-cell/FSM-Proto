-- Composite tenancy foreign keys for the quote tables.
--
-- Same treatment as drizzle/0012_composite_org_fks.sql, which this extends: the
-- seven keys between quotes/quote_lines and the other organization-scoped
-- tables become (organization_id, <column>) REFERENCES parent (organization_id,
-- id), so a quote cannot be written against another company's customer, site,
-- asset or write-up however wrong the query is.
--
-- Six of the seven null the pointer when the parent goes, and use the column
-- list for it: a plain ON DELETE SET NULL would null organization_id too, which
-- is NOT NULL, and would fail at delete time rather than here. The seventh,
-- a line's quote, cascades, because a line has no meaning without one.
--
-- No pre-flight check here, unlike 0012. These tables are created empty by
-- 0013_quotes.sql in the same deploy, so there is no existing row that could
-- already be pointing across organizations.
--
-- Requires PostgreSQL 15 or newer, for ON DELETE SET NULL (column_list).
ALTER TABLE "quote_lines" DROP CONSTRAINT IF EXISTS "quote_lines_quote_id_quotes_id_fk";
--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_quote_id_quotes_id_fk"
  FOREIGN KEY ("organization_id", "quote_id") REFERENCES "quotes" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "quote_lines" DROP CONSTRAINT IF EXISTS "quote_lines_price_book_item_id_price_book_items_id_fk";
--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_price_book_item_id_price_book_items_id_fk"
  FOREIGN KEY ("organization_id", "price_book_item_id") REFERENCES "price_book_items" ("organization_id", "id")
  ON DELETE SET NULL (price_book_item_id);
--> statement-breakpoint
ALTER TABLE "quotes" DROP CONSTRAINT IF EXISTS "quotes_customer_id_customers_id_fk";
--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_customer_id_customers_id_fk"
  FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers" ("organization_id", "id")
  ON DELETE SET NULL (customer_id);
--> statement-breakpoint
ALTER TABLE "quotes" DROP CONSTRAINT IF EXISTS "quotes_location_id_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_location_id_locations_id_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations" ("organization_id", "id")
  ON DELETE SET NULL (location_id);
--> statement-breakpoint
ALTER TABLE "quotes" DROP CONSTRAINT IF EXISTS "quotes_asset_id_assets_id_fk";
--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_asset_id_assets_id_fk"
  FOREIGN KEY ("organization_id", "asset_id") REFERENCES "assets" ("organization_id", "id")
  ON DELETE SET NULL (asset_id);
--> statement-breakpoint
ALTER TABLE "quotes" DROP CONSTRAINT IF EXISTS "quotes_deficiency_id_deficiencies_id_fk";
--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_deficiency_id_deficiencies_id_fk"
  FOREIGN KEY ("organization_id", "deficiency_id") REFERENCES "deficiencies" ("organization_id", "id")
  ON DELETE SET NULL (deficiency_id);
--> statement-breakpoint
ALTER TABLE "quotes" DROP CONSTRAINT IF EXISTS "quotes_raised_work_order_id_work_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_raised_work_order_id_work_orders_id_fk"
  FOREIGN KEY ("organization_id", "raised_work_order_id") REFERENCES "work_orders" ("organization_id", "id")
  ON DELETE SET NULL (raised_work_order_id);
