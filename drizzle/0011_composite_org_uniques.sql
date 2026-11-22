ALTER TABLE "assets" ADD CONSTRAINT "assets_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "price_book_items" ADD CONSTRAINT "price_book_items_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "technicians" ADD CONSTRAINT "technicians_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_org_id_uq" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_org_id_uq" UNIQUE("organization_id","id");