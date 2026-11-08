import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";
import { rollUpWorkOrderStatus } from "@/lib/domain/work-orders";

/**
 * Recomputes the work order's denormalized status from its visits. Called after
 * anything that could change a visit, so the stored value cannot drift from the
 * truth. closed_at is stamped when it finishes and cleared if it is reopened.
 *
 * Lives here rather than in the work-orders actions module: every export of a
 * "use server" file is a public endpoint, and this takes a database handle.
 */
export async function refreshWorkOrderStatus(db: Db, orgId: string, workOrderId: string): Promise<void> {
  const rows = await db
    .select({ status: schema.visits.status, outcome: schema.visits.outcome })
    .from(schema.visits)
    .where(and(eq(schema.visits.organizationId, orgId), eq(schema.visits.workOrderId, workOrderId)));
  const status = rollUpWorkOrderStatus(rows);
  const finished = status === "completed" || status === "cancelled";
  await db
    .update(schema.workOrders)
    .set({ status, closedAt: finished ? sql`coalesce(${schema.workOrders.closedAt}, now())` : null })
    .where(and(eq(schema.workOrders.organizationId, orgId), eq(schema.workOrders.id, workOrderId)));
}
