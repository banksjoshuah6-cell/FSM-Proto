-- Composite tenancy foreign keys for invoicing.
--
-- Same treatment as drizzle/0012_composite_org_fks.sql, which this extends. Two
-- keys here cross between organization-scoped tables: the invoice's customer,
-- and the sales order's pointer at the invoice that billed it. Both become
-- (organization_id, <column>) REFERENCES parent (organization_id, id), so one
-- company's invoice cannot be addressed to another company's customer, and a
-- job cannot be billed on somebody else's invoice.
--
-- Both null the pointer when the parent goes, and both use the column list to
-- do it: a plain ON DELETE SET NULL would null organization_id too, which is
-- NOT NULL, and would fail at delete time rather than here. Neither cascades,
-- because both children outlive their parent — an invoice is a financial
-- record that survives the customer being removed, which is also why it copies
-- the customer's name.
--
-- No pre-flight check, unlike 0012: invoices is created empty by
-- 0018_invoices.sql in the same deploy, and sales_orders.invoice_id is a new
-- column on which every existing row is null.
--
-- Requires PostgreSQL 15 or newer, for ON DELETE SET NULL (column_list).
ALTER TABLE "invoices" DROP CONSTRAINT IF EXISTS "invoices_customer_id_customers_id_fk";
--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_id_customers_id_fk"
  FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers" ("organization_id", "id")
  ON DELETE SET NULL (customer_id);
--> statement-breakpoint
ALTER TABLE "sales_orders" DROP CONSTRAINT IF EXISTS "sales_orders_invoice_id_invoices_id_fk";
--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_invoice_id_invoices_id_fk"
  FOREIGN KEY ("organization_id", "invoice_id") REFERENCES "invoices" ("organization_id", "id")
  ON DELETE SET NULL (invoice_id);
