"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { schema, type Db } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit } from "@/lib/dal";
import { refreshSalesOrder } from "@/lib/fsm/billing";
import { fields, isUuid, optionalMoney, requiredMoney, text } from "@/lib/validation";

const PATH = "/sales-orders";

/** Statuses in which the office may still change what is on the order. */
const EDITABLE = ["draft", "ready"] as const;

async function loadOrder(db: Db, orgId: string, salesOrderId: string) {
  const [order] = await db
    .select({ id: schema.salesOrders.id, status: schema.salesOrders.status, workOrderId: schema.salesOrders.workOrderId, number: schema.salesOrders.number })
    .from(schema.salesOrders)
    .where(and(eq(schema.salesOrders.organizationId, orgId), eq(schema.salesOrders.id, salesOrderId)))
    .limit(1);
  return order ?? null;
}

function editable(status: string): boolean {
  return (EDITABLE as readonly string[]).includes(status);
}

/** The order a line belongs to, so edits to an invoiced order can be refused. */
async function orderOfLine(db: Db, orgId: string, lineId: string) {
  const [row] = await db
    .select({ salesOrderId: schema.salesOrderLines.salesOrderId, status: schema.salesOrders.status })
    .from(schema.salesOrderLines)
    .innerJoin(schema.salesOrders, eq(schema.salesOrders.id, schema.salesOrderLines.salesOrderId))
    .where(and(eq(schema.salesOrderLines.organizationId, orgId), eq(schema.salesOrderLines.id, lineId)))
    .limit(1);
  return row ?? null;
}

/** Re-reads the visits and rebuilds any line a person hasn't edited. */
export async function rebuildSalesOrder(salesOrderId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(salesOrderId)) return;
  const order = await loadOrder(db, ctx.orgId, salesOrderId);
  // Only a draft is rebuilt: refreshSalesOrder works on the work order's open
  // order, and asking it from a cancelled or invoiced one would rebuild a
  // different order than the one on screen.
  if (!order || order.status !== "draft") return;
  await refreshSalesOrder(db, ctx.orgId, order.workOrderId);
  await logAudit(db, ctx, "Rebuilt a sales order from its visits", { type: "sales_order", id: salesOrderId });
  revalidatePath(`${PATH}/${salesOrderId}`);
}

const LineSchema = z.object({
  description: z.string().trim().min(1, "Say what this is.").max(200),
  quantity: z
    .string()
    .trim()
    .refine((v) => Number.isFinite(Number(v)) && Number(v) > 0, "Enter a quantity.")
    .transform(Number),
  unitPrice: requiredMoney,
});

/**
 * Editing a line marks it overridden, which is what stops a later rebuild from
 * quietly putting the generated price back.
 */
export async function updateSalesOrderLine(lineId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(lineId)) return { error: "That line doesn't exist." };
  const values = fields(formData);
  const parsed = LineSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const owner = await orderOfLine(db, ctx.orgId, lineId);
  if (!owner) return { error: "That line doesn't exist.", values };
  if (!editable(owner.status)) return { error: `This sales order is ${owner.status} and can't be changed.`, values };

  const [row] = await db
    .update(schema.salesOrderLines)
    .set({
      description: parsed.data.description,
      quantity: parsed.data.quantity,
      unitPriceCents: parsed.data.unitPrice,
      overridden: true,
    })
    .where(and(eq(schema.salesOrderLines.organizationId, ctx.orgId), eq(schema.salesOrderLines.id, lineId)))
    .returning({ salesOrderId: schema.salesOrderLines.salesOrderId });
  if (!row) return { error: "That line doesn't exist.", values };

  await logAudit(db, ctx, `Repriced a sales order line`, { type: "sales_order", id: row.salesOrderId });
  revalidatePath(`${PATH}/${row.salesOrderId}`);
  return { ok: "Line updated." };
}

export async function removeSalesOrderLine(lineId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(lineId)) return;
  const owner = await orderOfLine(db, ctx.orgId, lineId);
  if (!owner || !editable(owner.status)) return;
  const [row] = await db
    .delete(schema.salesOrderLines)
    .where(and(eq(schema.salesOrderLines.organizationId, ctx.orgId), eq(schema.salesOrderLines.id, lineId)))
    .returning({ salesOrderId: schema.salesOrderLines.salesOrderId, description: schema.salesOrderLines.description });
  if (!row) return;
  // Removing a chargeable line is exactly the kind of thing the audit log is for.
  await logAudit(db, ctx, `Removed sales order line “${row.description}”`, { type: "sales_order", id: row.salesOrderId });
  revalidatePath(`${PATH}/${row.salesOrderId}`);
}

const ManualLineSchema = z.object({
  description: z.string().trim().min(1, "Say what this is.").max(200),
  kind: z.enum(schema.lineKind.enumValues),
  quantity: z
    .string()
    .trim()
    .refine((v) => Number.isFinite(Number(v)) && Number(v) > 0, "Enter a quantity.")
    .transform(Number),
  unitPrice: optionalMoney,
});

export async function addSalesOrderLine(salesOrderId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(salesOrderId)) return { error: "That sales order doesn't exist." };
  const values = fields(formData);
  const parsed = ManualLineSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const order = await loadOrder(db, ctx.orgId, salesOrderId);
  if (!order) return { error: "That sales order doesn't exist.", values };
  if (!editable(order.status)) return { error: `This sales order is ${order.status} and can't be changed.`, values };

  await db.insert(schema.salesOrderLines).values({
    organizationId: ctx.orgId,
    salesOrderId,
    description: parsed.data.description,
    kind: parsed.data.kind,
    quantity: parsed.data.quantity,
    unitPriceCents: parsed.data.unitPrice ?? 0,
    sourceType: "manual",
    // Added by hand, so a rebuild must never touch it.
    overridden: true,
  });
  await logAudit(db, ctx, "Added a sales order line", { type: "sales_order", id: salesOrderId });
  revalidatePath(`${PATH}/${salesOrderId}`);
  return { ok: "Line added." };
}

const SettableStatus = z.enum(["draft", "ready", "cancelled"]);

export async function setSalesOrderStatus(salesOrderId: string, status: "draft" | "ready" | "cancelled"): Promise<void> {
  const { ctx, db } = await authorize("manager");
  // The TypeScript type is not a runtime check: a Server Action receives whatever
  // the client posted. "invoiced" is in the database enum but is not something
  // this screen may set, and anything else would be a 500.
  if (!isUuid(salesOrderId) || !SettableStatus.safeParse(status).success) return;
  // An invoiced order is history; a cancelled one stays cancelled. Only the
  // two working states move between each other or to cancelled.
  const current = await loadOrder(db, ctx.orgId, salesOrderId);
  if (!current || !editable(current.status)) return;
  const [row] = await db
    .update(schema.salesOrders)
    .set({
      status,
      approvedByUserId: status === "ready" ? ctx.userId : null,
      approvedAt: status === "ready" ? new Date() : null,
    })
    .where(and(eq(schema.salesOrders.organizationId, ctx.orgId), eq(schema.salesOrders.id, salesOrderId)))
    .returning({ number: schema.salesOrders.number });
  if (row) {
    await logAudit(db, ctx, `Marked ${row.number} ${status === "ready" ? "ready to charge" : status}`, {
      type: "sales_order",
      id: salesOrderId,
    });
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${salesOrderId}`);
}

const NotesSchema = z.object({ notes: text(2000), poNumber: text(60) });

export async function updateSalesOrder(salesOrderId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(salesOrderId)) return { error: "That sales order doesn't exist." };
  const values = fields(formData);
  const parsed = NotesSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const order = await loadOrder(db, ctx.orgId, salesOrderId);
  if (!order) return { error: "That sales order doesn't exist.", values };
  if (order.status === "invoiced") return { error: "This sales order has been invoiced and can't be changed.", values };

  await db
    .update(schema.salesOrders)
    .set({ notes: parsed.data.notes, poNumber: parsed.data.poNumber })
    .where(and(eq(schema.salesOrders.organizationId, ctx.orgId), eq(schema.salesOrders.id, salesOrderId)));
  await logAudit(db, ctx, "Updated sales order notes and PO", { type: "sales_order", id: salesOrderId });
  revalidatePath(`${PATH}/${salesOrderId}`);
  return { ok: "Saved." };
}
