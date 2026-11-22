"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { schema } from "@/db";
import { authorize, logAudit } from "@/lib/dal";
import { todayIso } from "@/lib/domain/dates";
import { canTransitionDeficiency } from "@/lib/domain/pricing";
import { DEFAULT_VISIT_MINUTES, formatWorkOrderNumber } from "@/lib/domain/work-orders";
import { isUuid } from "@/lib/validation";

const PATH = "/deficiencies";

export async function setDeficiencyStatus(
  deficiencyId: string,
  status: "quoted" | "approved" | "declined" | "dismissed" | "resolved",
): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(deficiencyId)) return;

  const [current] = await db
    .select({ status: schema.deficiencies.status, title: schema.deficiencies.title })
    .from(schema.deficiencies)
    .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, deficiencyId)))
    .limit(1);
  // The same table the buttons are built from, so the UI cannot offer a move
  // this refuses.
  if (!current || !canTransitionDeficiency(current.status, status)) return;

  const closed = status === "dismissed" || status === "resolved";
  await db
    .update(schema.deficiencies)
    .set({ status, closedAt: closed ? new Date() : null })
    .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, deficiencyId)));
  await logAudit(db, ctx, `Marked deficiency “${current.title}” ${status}`, { type: "deficiency", id: deficiencyId });
  revalidatePath(PATH);
}

/**
 * Turns a deficiency into a job. This is the step the technician deliberately
 * cannot take from the field: raising work commits somebody to paying for it.
 */
export async function raiseWorkOrder(deficiencyId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(deficiencyId)) return;

  const [deficiency] = await db
    .select()
    .from(schema.deficiencies)
    .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, deficiencyId)))
    .limit(1);
  if (!deficiency || !canTransitionDeficiency(deficiency.status, "scheduled")) return;

  const created = await db.transaction(async (tx) => {
    const [org] = await tx
      .update(schema.organizations)
      .set({ workOrderSeq: sql`${schema.organizations.workOrderSeq} + 1` })
      .where(eq(schema.organizations.id, ctx.orgId))
      .returning({ seq: schema.organizations.workOrderSeq });

    const [workOrder] = await tx
      .insert(schema.workOrders)
      .values({
        organizationId: ctx.orgId,
        number: formatWorkOrderNumber(org.seq),
        customerId: deficiency.customerId,
        locationId: deficiency.locationId,
        assetId: deficiency.assetId,
        title: deficiency.title,
        reportedProblem: [deficiency.detail, deficiency.partsNeeded && `Parts needed: ${deficiency.partsNeeded}`]
          .filter(Boolean)
          .join("\n\n"),
        // A safety finding is an emergency; everything else is normal work
        // until somebody decides otherwise.
        priority: deficiency.severity === "safety" ? "emergency" : "standard",
        status: "new",
        source: "deficiency",
        nteCents: deficiency.estimateCents,
        openedOn: todayIso(),
        createdByUserId: ctx.userId,
      })
      .returning({ id: schema.workOrders.id, number: schema.workOrders.number });

    await tx.insert(schema.visits).values({
      organizationId: ctx.orgId,
      workOrderId: workOrder.id,
      seq: 1,
      status: "unassigned",
      durationMinutes: DEFAULT_VISIT_MINUTES,
    });

    await tx
      .update(schema.deficiencies)
      .set({ status: "scheduled", resolvedWorkOrderId: workOrder.id })
      .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, deficiencyId)));

    return workOrder;
  });

  await logAudit(db, ctx, `Raised ${created.number} from a deficiency`, { type: "deficiency", id: deficiencyId });
  revalidatePath(PATH);
  revalidatePath("/work-orders");
  revalidatePath("/dispatch");
  redirect(`/work-orders/${created.id}`);
}
