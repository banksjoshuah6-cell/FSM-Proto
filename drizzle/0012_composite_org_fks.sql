-- Composite tenancy foreign keys.
--
-- Until now every foreign key in this schema was single-column:
-- work_orders.customer_id REFERENCES customers(id). The database therefore had
-- no idea that a work order and its customer are supposed to belong to the same
-- company, and would happily store a row in one organization pointing at a row
-- in another. Tenant isolation rested entirely on every query remembering to
-- say `organization_id = $1`, and an audit found five places where it did not.
--
-- This replaces all 36 foreign keys between two organization-scoped tables with
-- composite ones: (organization_id, <column>) REFERENCES
-- parent (organization_id, id). A cross-organization pointer now fails at the
-- database, whatever the application code forgets. The 16 keys pointing at
-- `users` are left alone, because accounts are global: one person can work for
-- two contractors.
--
-- Each key keeps its original name, so error messages stay recognisable and the
-- drizzle snapshot is not disturbed.
--
-- Written by hand because drizzle-orm cannot express the delete action 22 of
-- these need: `UpdateDeleteAction` is a bare string union with no column list.
--
-- Requires PostgreSQL 15 or newer, for ON DELETE SET NULL (column_list).

-- Pre-flight.
--
-- An existing cross-organization pointer would make one of the ALTERs below
-- fail anyway, but with a message about a single constraint rather than a list
-- of what is actually wrong. This checks all 36 relationships first and refuses
-- the whole migration with the full picture.
--
-- It never repairs anything. Nulling a pointer destroys a link somebody made,
-- so that decision belongs to a person running `npm run db:preflight` with
-- FIX_CROSS_ORG=true, which records every change in the audit log. A migration
-- that quietly edited data on the way past would erase exactly the evidence of
-- what the application had been doing wrong.
DO $$
DECLARE
  r record;
  n bigint;
  total bigint := 0;
  detail text := '';
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('assets', 'location_id', 'locations'),
      ('attachments', 'asset_id', 'assets'),
      ('attachments', 'visit_id', 'visits'),
      ('attachments', 'work_order_id', 'work_orders'),
      ('deficiencies', 'asset_id', 'assets'),
      ('deficiencies', 'customer_id', 'customers'),
      ('deficiencies', 'location_id', 'locations'),
      ('deficiencies', 'resolved_work_order_id', 'work_orders'),
      ('deficiencies', 'visit_id', 'visits'),
      ('deficiencies', 'work_order_id', 'work_orders'),
      ('locations', 'customer_id', 'customers'),
      ('sales_order_lines', 'price_book_item_id', 'price_book_items'),
      ('sales_order_lines', 'sales_order_id', 'sales_orders'),
      ('sales_order_lines', 'visit_id', 'visits'),
      ('sales_orders', 'customer_id', 'customers'),
      ('sales_orders', 'work_order_id', 'work_orders'),
      ('sync_mutations', 'visit_id', 'visits'),
      ('technician_trades', 'technician_id', 'technicians'),
      ('technician_trades', 'trade_id', 'trades'),
      ('technicians', 'home_base_location_id', 'locations'),
      ('time_entries', 'technician_id', 'technicians'),
      ('time_entries', 'visit_id', 'visits'),
      ('visit_notes', 'visit_id', 'visits'),
      ('visit_parts', 'price_book_item_id', 'price_book_items'),
      ('visit_parts', 'visit_id', 'visits'),
      ('visit_signoffs', 'attachment_id', 'attachments'),
      ('visit_signoffs', 'visit_id', 'visits'),
      ('visits', 'technician_id', 'technicians'),
      ('visits', 'work_order_id', 'work_orders'),
      ('warranty_terms', 'asset_id', 'assets'),
      ('work_order_comments', 'visit_id', 'visits'),
      ('work_order_comments', 'work_order_id', 'work_orders'),
      ('work_orders', 'asset_id', 'assets'),
      ('work_orders', 'customer_id', 'customers'),
      ('work_orders', 'location_id', 'locations'),
      ('work_orders', 'trade_id', 'trades')
    ) AS v(child, col, parent)
  LOOP
    EXECUTE format(
      'SELECT count(*) FROM %I c JOIN %I p ON p.id = c.%I'
      ' WHERE c.%I IS NOT NULL AND c.organization_id <> p.organization_id',
      r.child, r.parent, r.col, r.col
    ) INTO n;
    IF n > 0 THEN
      total := total + n;
      detail := detail || chr(10) || format('  %s.%s -> %s: %s row(s)', r.child, r.col, r.parent, n);
      RAISE WARNING 'cross-organization rows in %.% -> % (% row(s))', r.child, r.col, r.parent, n;
    END IF;
  END LOOP;
  IF total > 0 THEN
    RAISE EXCEPTION 'Tenant isolation: % cross-organization reference(s) found.%', total, detail
      USING HINT = 'Run `npm run db:preflight` to list every offending row. To null those pointers and record each one in the audit log, re-run it with FIX_CROSS_ORG=true. This migration will not change data by itself.';
  END IF;
END $$;
--> statement-breakpoint
-- The 22 keys whose parent going away leaves the child behind.
--
-- These cannot use a plain ON DELETE SET NULL. The composite key spans
-- (organization_id, <column>), and a plain SET NULL nulls every column in the
-- key -- including organization_id, which is NOT NULL. That does not fail when
-- the migration runs. It fails later, in production, the first time somebody
-- deletes a customer, with a not-null violation nobody will connect to this
-- change. The column list confines the null to the pointer itself.
ALTER TABLE "assets" DROP CONSTRAINT IF EXISTS "assets_location_id_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_location_id_locations_id_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations" ("organization_id", "id")
  ON DELETE SET NULL (location_id);
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT IF EXISTS "attachments_asset_id_assets_id_fk";
--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_asset_id_assets_id_fk"
  FOREIGN KEY ("organization_id", "asset_id") REFERENCES "assets" ("organization_id", "id")
  ON DELETE SET NULL (asset_id);
--> statement-breakpoint
ALTER TABLE "deficiencies" DROP CONSTRAINT IF EXISTS "deficiencies_asset_id_assets_id_fk";
--> statement-breakpoint
ALTER TABLE "deficiencies" ADD CONSTRAINT "deficiencies_asset_id_assets_id_fk"
  FOREIGN KEY ("organization_id", "asset_id") REFERENCES "assets" ("organization_id", "id")
  ON DELETE SET NULL (asset_id);
--> statement-breakpoint
ALTER TABLE "deficiencies" DROP CONSTRAINT IF EXISTS "deficiencies_customer_id_customers_id_fk";
--> statement-breakpoint
ALTER TABLE "deficiencies" ADD CONSTRAINT "deficiencies_customer_id_customers_id_fk"
  FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers" ("organization_id", "id")
  ON DELETE SET NULL (customer_id);
--> statement-breakpoint
ALTER TABLE "deficiencies" DROP CONSTRAINT IF EXISTS "deficiencies_location_id_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "deficiencies" ADD CONSTRAINT "deficiencies_location_id_locations_id_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations" ("organization_id", "id")
  ON DELETE SET NULL (location_id);
--> statement-breakpoint
ALTER TABLE "deficiencies" DROP CONSTRAINT IF EXISTS "deficiencies_resolved_work_order_id_work_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "deficiencies" ADD CONSTRAINT "deficiencies_resolved_work_order_id_work_orders_id_fk"
  FOREIGN KEY ("organization_id", "resolved_work_order_id") REFERENCES "work_orders" ("organization_id", "id")
  ON DELETE SET NULL (resolved_work_order_id);
--> statement-breakpoint
ALTER TABLE "deficiencies" DROP CONSTRAINT IF EXISTS "deficiencies_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "deficiencies" ADD CONSTRAINT "deficiencies_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE SET NULL (visit_id);
--> statement-breakpoint
ALTER TABLE "deficiencies" DROP CONSTRAINT IF EXISTS "deficiencies_work_order_id_work_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "deficiencies" ADD CONSTRAINT "deficiencies_work_order_id_work_orders_id_fk"
  FOREIGN KEY ("organization_id", "work_order_id") REFERENCES "work_orders" ("organization_id", "id")
  ON DELETE SET NULL (work_order_id);
--> statement-breakpoint
ALTER TABLE "locations" DROP CONSTRAINT IF EXISTS "locations_customer_id_customers_id_fk";
--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_customer_id_customers_id_fk"
  FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers" ("organization_id", "id")
  ON DELETE SET NULL (customer_id);
--> statement-breakpoint
ALTER TABLE "sales_order_lines" DROP CONSTRAINT IF EXISTS "sales_order_lines_price_book_item_id_price_book_items_id_fk";
--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_price_book_item_id_price_book_items_id_fk"
  FOREIGN KEY ("organization_id", "price_book_item_id") REFERENCES "price_book_items" ("organization_id", "id")
  ON DELETE SET NULL (price_book_item_id);
--> statement-breakpoint
ALTER TABLE "sales_order_lines" DROP CONSTRAINT IF EXISTS "sales_order_lines_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE SET NULL (visit_id);
--> statement-breakpoint
ALTER TABLE "sales_orders" DROP CONSTRAINT IF EXISTS "sales_orders_customer_id_customers_id_fk";
--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_customer_id_customers_id_fk"
  FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers" ("organization_id", "id")
  ON DELETE SET NULL (customer_id);
--> statement-breakpoint
ALTER TABLE "sync_mutations" DROP CONSTRAINT IF EXISTS "sync_mutations_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "sync_mutations" ADD CONSTRAINT "sync_mutations_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE SET NULL (visit_id);
--> statement-breakpoint
ALTER TABLE "technicians" DROP CONSTRAINT IF EXISTS "technicians_home_base_location_id_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "technicians" ADD CONSTRAINT "technicians_home_base_location_id_locations_id_fk"
  FOREIGN KEY ("organization_id", "home_base_location_id") REFERENCES "locations" ("organization_id", "id")
  ON DELETE SET NULL (home_base_location_id);
--> statement-breakpoint
ALTER TABLE "visit_parts" DROP CONSTRAINT IF EXISTS "visit_parts_price_book_item_id_price_book_items_id_fk";
--> statement-breakpoint
ALTER TABLE "visit_parts" ADD CONSTRAINT "visit_parts_price_book_item_id_price_book_items_id_fk"
  FOREIGN KEY ("organization_id", "price_book_item_id") REFERENCES "price_book_items" ("organization_id", "id")
  ON DELETE SET NULL (price_book_item_id);
--> statement-breakpoint
ALTER TABLE "visit_signoffs" DROP CONSTRAINT IF EXISTS "visit_signoffs_attachment_id_attachments_id_fk";
--> statement-breakpoint
ALTER TABLE "visit_signoffs" ADD CONSTRAINT "visit_signoffs_attachment_id_attachments_id_fk"
  FOREIGN KEY ("organization_id", "attachment_id") REFERENCES "attachments" ("organization_id", "id")
  ON DELETE SET NULL (attachment_id);
--> statement-breakpoint
ALTER TABLE "visits" DROP CONSTRAINT IF EXISTS "visits_technician_id_technicians_id_fk";
--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_technician_id_technicians_id_fk"
  FOREIGN KEY ("organization_id", "technician_id") REFERENCES "technicians" ("organization_id", "id")
  ON DELETE SET NULL (technician_id);
--> statement-breakpoint
ALTER TABLE "work_order_comments" DROP CONSTRAINT IF EXISTS "work_order_comments_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "work_order_comments" ADD CONSTRAINT "work_order_comments_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE SET NULL (visit_id);
--> statement-breakpoint
ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_asset_id_assets_id_fk";
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_asset_id_assets_id_fk"
  FOREIGN KEY ("organization_id", "asset_id") REFERENCES "assets" ("organization_id", "id")
  ON DELETE SET NULL (asset_id);
--> statement-breakpoint
ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_customer_id_customers_id_fk";
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_customer_id_customers_id_fk"
  FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers" ("organization_id", "id")
  ON DELETE SET NULL (customer_id);
--> statement-breakpoint
ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_location_id_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_location_id_locations_id_fk"
  FOREIGN KEY ("organization_id", "location_id") REFERENCES "locations" ("organization_id", "id")
  ON DELETE SET NULL (location_id);
--> statement-breakpoint
ALTER TABLE "work_orders" DROP CONSTRAINT IF EXISTS "work_orders_trade_id_trades_id_fk";
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_trade_id_trades_id_fk"
  FOREIGN KEY ("organization_id", "trade_id") REFERENCES "trades" ("organization_id", "id")
  ON DELETE SET NULL (trade_id);
--> statement-breakpoint
-- The 14 keys whose child has no meaning without its parent: a visit's time
-- entries are part of that visit. CASCADE was already right and stays.
ALTER TABLE "attachments" DROP CONSTRAINT IF EXISTS "attachments_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT IF EXISTS "attachments_work_order_id_work_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_work_order_id_work_orders_id_fk"
  FOREIGN KEY ("organization_id", "work_order_id") REFERENCES "work_orders" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "sales_order_lines" DROP CONSTRAINT IF EXISTS "sales_order_lines_sales_order_id_sales_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_sales_order_id_sales_orders_id_fk"
  FOREIGN KEY ("organization_id", "sales_order_id") REFERENCES "sales_orders" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "sales_orders" DROP CONSTRAINT IF EXISTS "sales_orders_work_order_id_work_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_work_order_id_work_orders_id_fk"
  FOREIGN KEY ("organization_id", "work_order_id") REFERENCES "work_orders" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "technician_trades" DROP CONSTRAINT IF EXISTS "technician_trades_technician_id_technicians_id_fk";
--> statement-breakpoint
ALTER TABLE "technician_trades" ADD CONSTRAINT "technician_trades_technician_id_technicians_id_fk"
  FOREIGN KEY ("organization_id", "technician_id") REFERENCES "technicians" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "technician_trades" DROP CONSTRAINT IF EXISTS "technician_trades_trade_id_trades_id_fk";
--> statement-breakpoint
ALTER TABLE "technician_trades" ADD CONSTRAINT "technician_trades_trade_id_trades_id_fk"
  FOREIGN KEY ("organization_id", "trade_id") REFERENCES "trades" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "time_entries" DROP CONSTRAINT IF EXISTS "time_entries_technician_id_technicians_id_fk";
--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_technician_id_technicians_id_fk"
  FOREIGN KEY ("organization_id", "technician_id") REFERENCES "technicians" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "time_entries" DROP CONSTRAINT IF EXISTS "time_entries_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "visit_notes" DROP CONSTRAINT IF EXISTS "visit_notes_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "visit_notes" ADD CONSTRAINT "visit_notes_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "visit_parts" DROP CONSTRAINT IF EXISTS "visit_parts_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "visit_parts" ADD CONSTRAINT "visit_parts_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "visit_signoffs" DROP CONSTRAINT IF EXISTS "visit_signoffs_visit_id_visits_id_fk";
--> statement-breakpoint
ALTER TABLE "visit_signoffs" ADD CONSTRAINT "visit_signoffs_visit_id_visits_id_fk"
  FOREIGN KEY ("organization_id", "visit_id") REFERENCES "visits" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "visits" DROP CONSTRAINT IF EXISTS "visits_work_order_id_work_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_work_order_id_work_orders_id_fk"
  FOREIGN KEY ("organization_id", "work_order_id") REFERENCES "work_orders" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "warranty_terms" DROP CONSTRAINT IF EXISTS "warranty_terms_asset_id_assets_id_fk";
--> statement-breakpoint
ALTER TABLE "warranty_terms" ADD CONSTRAINT "warranty_terms_asset_id_assets_id_fk"
  FOREIGN KEY ("organization_id", "asset_id") REFERENCES "assets" ("organization_id", "id")
  ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "work_order_comments" DROP CONSTRAINT IF EXISTS "work_order_comments_work_order_id_work_orders_id_fk";
--> statement-breakpoint
ALTER TABLE "work_order_comments" ADD CONSTRAINT "work_order_comments_work_order_id_work_orders_id_fk"
  FOREIGN KEY ("organization_id", "work_order_id") REFERENCES "work_orders" ("organization_id", "id")
  ON DELETE CASCADE;
