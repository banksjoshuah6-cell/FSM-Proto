"use server";

import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { schema, type Db } from "@/db";
import type { CommentVisibility } from "@/db/schema";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, can, logAudit, ownedId, type Ctx } from "@/lib/dal";
import { todayIso } from "@/lib/domain/dates";
import { COMMENT_VISIBILITY_LABEL } from "@/lib/domain/timeline";
import { canTransition } from "@/lib/domain/visits";
import { DEFAULT_VISIT_MINUTES, formatWorkOrderNumber } from "@/lib/domain/work-orders";
import { refreshWorkOrderStatus } from "@/lib/fsm/work-orders";
import { fields, isUuid, optionalMoney, text } from "@/lib/validation";

const WorkOrderSchema = z.object({
  title: z.string().trim().min(3, "Say what needs doing.").max(160),
  customerId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  locationId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  assetId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  tradeId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  priority: z.enum(schema.workOrderPriority.enumValues),
  reportedProblem: text(4000),
  poNumber: text(60),
  nte: optionalMoney,
  requestedByName: text(120),
  requestedByPhone: text(40),
  promisedBy: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || !Number.isNaN(Date.parse(v)), "Enter a valid date and time.")
    .transform((v) => (v ? new Date(v) : null)),
});

/**
 * Checks that every id on the form really belongs to this organization, and
 * that they agree with each other.
 *
 * The customer needs checking in its own right and not only through the site:
 * a work order with no site and no asset — in-house work, or a job logged
 * before anyone knows the address — has nothing to overwrite the posted
 * customer with, so an id from another organization would be stored as it
 * arrived and the job would bill a stranger.
 */
async function resolveContext(
  db: Db,
  orgId: string,
  input: { customerId: string | null; locationId: string | null; assetId: string | null; tradeId: string | null },
): Promise<{ customerId: string | null; locationId: string | null; assetId: string | null; tradeId: string | null } | string> {
  const { assetId } = input;
  let { customerId, locationId } = input;

  const tradeId = await ownedId(db, orgId, schema.trades, input.tradeId);
  if (input.tradeId && !tradeId) return "That trade doesn't exist.";

  if (locationId) {
    const [site] = await db
      .select({ id: schema.locations.id, customerId: schema.locations.customerId })
      .from(schema.locations)
      .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.id, locationId)))
      .limit(1);
    if (!site) return "That site doesn't exist.";
    // The site decides the customer: one source of truth, so a work order can
    // never claim a customer that does not own the address on it.
    customerId = site.customerId;
  }

  if (assetId) {
    const [asset] = await db
      .select({ id: schema.assets.id, locationId: schema.assets.locationId })
      .from(schema.assets)
      .where(and(eq(schema.assets.organizationId, orgId), eq(schema.assets.id, assetId)))
      .limit(1);
    if (!asset) return "That asset doesn't exist.";
    if (!locationId && asset.locationId) {
      // Picking equipment with no site stated fills the site in from the asset.
      const [site] = await db
        .select({ id: schema.locations.id, customerId: schema.locations.customerId })
        .from(schema.locations)
        .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.id, asset.locationId)))
        .limit(1);
      if (site) {
        locationId = site.id;
        customerId = site.customerId;
      }
    } else if (locationId && asset.locationId && asset.locationId !== locationId) {
      return "That asset is at a different site. Pick the site it's actually at.";
    }
  }

  // Only reached when neither a site nor an asset settled the customer; where
  // one did, customerId is already that site's and is ours by construction.
  if (customerId === input.customerId && customerId !== null) {
    const owned = await ownedId(db, orgId, schema.customers, customerId);
    if (!owned) return "That customer doesn't exist.";
  }

  return { customerId, locationId, assetId, tradeId };
}

export async function createWorkOrder(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = WorkOrderSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const w = parsed.data;

  const resolved = await resolveContext(db, ctx.orgId, w);
  if (typeof resolved === "string") return { error: resolved, values };

  const created = await db.transaction(async (tx) => {
    // Bumping the counter on the organization row takes a row lock, so two
    // dispatchers creating a work order at the same moment cannot both get
    // WO-1042. No separate counter table, no gaps from failed inserts.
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
        ...resolved,
        title: w.title,
        reportedProblem: w.reportedProblem,
        priority: w.priority,
        status: "new",
        poNumber: w.poNumber,
        nteCents: w.nte,
        requestedByName: w.requestedByName,
        requestedByPhone: w.requestedByPhone,
        promisedBy: w.promisedBy,
        openedOn: todayIso(),
        createdByUserId: ctx.userId,
      })
      .returning({ id: schema.workOrders.id, number: schema.workOrders.number });

    // Every work order starts with one visit, sitting in the dispatch backlog.
    // Without it there would be nothing to drag onto the board.
    await tx.insert(schema.visits).values({
      organizationId: ctx.orgId,
      workOrderId: workOrder.id,
      seq: 1,
      status: "unassigned",
      durationMinutes: DEFAULT_VISIT_MINUTES,
    });

    return workOrder;
  });

  await logAudit(db, ctx, `Opened ${created.number} — ${w.title}`, { type: "work_order", id: created.id });
  revalidatePath("/work-orders");
  revalidatePath("/dispatch");
  redirect(`/work-orders/${created.id}`);
}

export async function updateWorkOrder(workOrderId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(workOrderId)) return { error: "Work order not found." };
  const values = fields(formData);
  const parsed = WorkOrderSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const w = parsed.data;

  const resolved = await resolveContext(db, ctx.orgId, w);
  if (typeof resolved === "string") return { error: resolved, values };

  const [updated] = await db
    .update(schema.workOrders)
    .set({
      ...resolved,
      title: w.title,
      reportedProblem: w.reportedProblem,
      priority: w.priority,
      poNumber: w.poNumber,
      nteCents: w.nte,
      requestedByName: w.requestedByName,
      requestedByPhone: w.requestedByPhone,
      promisedBy: w.promisedBy,
    })
    .where(and(eq(schema.workOrders.organizationId, ctx.orgId), eq(schema.workOrders.id, workOrderId)))
    .returning({ number: schema.workOrders.number });
  if (!updated) return { error: "Work order not found.", values };

  await logAudit(db, ctx, `Updated ${updated.number}`, { type: "work_order", id: workOrderId });
  revalidatePath(`/work-orders/${workOrderId}`);
  revalidatePath("/dispatch");
  return { ok: `${updated.number} saved.` };
}

const VisitSchema = z.object({
  durationHours: z
    .string()
    .trim()
    .refine((v) => /^\d{1,2}(\.\d{1,2})?$/.test(v) && Number(v) > 0 && Number(v) <= 12, "Enter hours between 0.25 and 12.")
    .transform((v) => Math.round(Number(v) * 60)),
  note: text(500),
});

/** Adds another trip to a work order, straight into the backlog. */
export async function addVisit(workOrderId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(workOrderId)) return { error: "Work order not found." };
  const values = fields(formData);
  const parsed = VisitSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const [workOrder] = await db
    .select({ id: schema.workOrders.id, number: schema.workOrders.number })
    .from(schema.workOrders)
    .where(and(eq(schema.workOrders.organizationId, ctx.orgId), eq(schema.workOrders.id, workOrderId)))
    .limit(1);
  if (!workOrder) return { error: "Work order not found.", values };

  // The next visit number is read and used inside one transaction that holds
  // the work order row, so two people adding a visit at once get 2 and 3, not
  // 2 and 2. The unique index on (work order, seq) is the backstop.
  const nextSeq = await db.transaction(async (tx) => {
    await tx
      .select({ id: schema.workOrders.id })
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, ctx.orgId), eq(schema.workOrders.id, workOrderId)))
      .for("update");
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${schema.visits.seq}), 0) + 1` })
      .from(schema.visits)
      .where(and(eq(schema.visits.organizationId, ctx.orgId), eq(schema.visits.workOrderId, workOrderId)));
    await tx.insert(schema.visits).values({
      organizationId: ctx.orgId,
      workOrderId,
      seq: next,
      status: "unassigned",
      durationMinutes: parsed.data.durationHours,
      internalNotes: parsed.data.note,
    });
    await refreshWorkOrderStatus(tx, ctx.orgId, workOrderId);
    return next;
  });

  await logAudit(db, ctx, `Added visit ${nextSeq} to ${workOrder.number}`, { type: "work_order", id: workOrderId });
  revalidatePath(`/work-orders/${workOrderId}`);
  revalidatePath("/dispatch");
  return { ok: `Visit ${nextSeq} added to the backlog.` };
}

/** Cancels every visit that has not finished, which closes the work order. */
export async function cancelWorkOrder(workOrderId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(workOrderId)) return;

  const [workOrder] = await db
    .select({ number: schema.workOrders.number })
    .from(schema.workOrders)
    .where(and(eq(schema.workOrders.organizationId, ctx.orgId), eq(schema.workOrders.id, workOrderId)))
    .limit(1);
  if (!workOrder) return;

  // Same rules as cancelling a visit from the board: a technician who is on
  // site right now cannot have the job cancelled out from under them, and
  // completed visits are left alone because the work happened and erasing it
  // would lose time and parts someone has to be billed for.
  const visits = await db
    .select({ id: schema.visits.id, status: schema.visits.status })
    .from(schema.visits)
    .where(and(eq(schema.visits.organizationId, ctx.orgId), eq(schema.visits.workOrderId, workOrderId)));
  const cancellable = visits.filter((v) => v.status !== "cancelled" && canTransition(v.status, "cancelled", "dispatcher"));
  if (visits.some((v) => v.status === "on_site")) {
    // A plain <form action> has nowhere to return a message, so the refusal
    // travels in the URL and the page shows it.
    redirect(`/work-orders/${workOrderId}?notice=on-site`);
  }
  if (cancellable.length) {
    await db
      .update(schema.visits)
      .set({ status: "cancelled", lockVersion: sql`${schema.visits.lockVersion} + 1` })
      .where(
        and(
          eq(schema.visits.organizationId, ctx.orgId),
          inArray(
            schema.visits.id,
            cancellable.map((v) => v.id),
          ),
        ),
      );
  }
  await refreshWorkOrderStatus(db, ctx.orgId, workOrderId);

  await logAudit(db, ctx, `Cancelled ${workOrder.number}`, { type: "work_order", id: workOrderId });
  revalidatePath(`/work-orders/${workOrderId}`);
  revalidatePath("/work-orders");
  revalidatePath("/dispatch");
}

/** Clears the review flag set when offline work landed on a cancelled visit. */
export async function clearNeedsReview(workOrderId: string): Promise<void> {
  const { ctx, db }: { ctx: Ctx; db: Db } = await authorize("manager");
  if (!isUuid(workOrderId)) return;
  const [row] = await db
    .update(schema.workOrders)
    .set({ needsReview: false })
    .where(and(eq(schema.workOrders.organizationId, ctx.orgId), eq(schema.workOrders.id, workOrderId)))
    .returning({ number: schema.workOrders.number });
  if (row) await logAudit(db, ctx, `Reviewed ${row.number}`, { type: "work_order", id: workOrderId });
  revalidatePath(`/work-orders/${workOrderId}`);
  revalidatePath("/dispatch");
}

const CommentSchema = z.object({
  body: z.string().trim().min(1, "Say something.").max(4000),
  visibility: z.enum(schema.commentVisibility.enumValues),
});

/**
 * Adds a comment to the job's timeline.
 *
 * Open to anyone who can see the work order, including a viewer: the point of
 * the thread is that whoever is working the job can say something, and a
 * read-only role is still a person in the building who knows something useful.
 */
export async function addWorkOrderComment(workOrderId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("viewer");
  if (!isUuid(workOrderId)) return { error: "Work order not found." };
  const values = fields(formData);
  const parsed = CommentSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const [workOrder] = await db
    .select({ id: schema.workOrders.id })
    .from(schema.workOrders)
    .where(and(eq(schema.workOrders.organizationId, ctx.orgId), eq(schema.workOrders.id, workOrderId)))
    .limit(1);
  if (!workOrder) return { error: "Work order not found.", values };

  // Anyone may talk to the office. Deciding that the customer reads it is the
  // same decision as widening an existing comment, which is manager-only, and
  // posting straight to "customer" must not be a way round that.
  const visibility = can(ctx, "manager") ? parsed.data.visibility : "office";

  const [comment] = await db
    .insert(schema.workOrderComments)
    .values({
      organizationId: ctx.orgId,
      workOrderId,
      body: parsed.data.body,
      visibility,
      authorUserId: ctx.userId,
      // Copied now, so the comment still says who wrote it after the account goes.
      authorName: ctx.userName,
      clientId: randomUUID(),
    })
    .returning({ id: schema.workOrderComments.id });

  await logAudit(db, ctx, `Commented on a work order (${COMMENT_VISIBILITY_LABEL[visibility].toLowerCase()})`, {
    type: "work_order",
    id: workOrderId,
  });
  revalidatePath(`/work-orders/${workOrderId}`);
  return {
    ok:
      visibility !== parsed.data.visibility
        ? "Comment added for the office. Only a manager can share a comment with the technician or the customer."
        : "Comment added.",
    values: comment ? undefined : values,
  };
}

/**
 * Changes who can read a comment after the fact.
 *
 * Manager and above, because widening one to the customer is a decision with
 * consequences outside the building.
 */
export async function setCommentVisibility(commentId: string, visibility: CommentVisibility): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(commentId)) return;
  if (!schema.commentVisibility.enumValues.includes(visibility)) return;

  const [row] = await db
    .update(schema.workOrderComments)
    .set({ visibility })
    .where(and(eq(schema.workOrderComments.organizationId, ctx.orgId), eq(schema.workOrderComments.id, commentId)))
    .returning({ workOrderId: schema.workOrderComments.workOrderId });
  if (!row) return;

  await logAudit(db, ctx, `Changed who can read a comment to ${COMMENT_VISIBILITY_LABEL[visibility].toLowerCase()}`, {
    type: "work_order",
    id: row.workOrderId,
  });
  revalidatePath(`/work-orders/${row.workOrderId}`);
}
