DROP INDEX "sales_order_lines_source_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "sales_orders_open_uq" ON "sales_orders" USING btree ("work_order_id") WHERE "sales_orders"."status" in ('draft', 'ready');--> statement-breakpoint
CREATE UNIQUE INDEX "visits_wo_seq_uq" ON "visits" USING btree ("work_order_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_order_lines_source_uq" ON "sales_order_lines" USING btree ("sales_order_id","source_type","source_id","kind");