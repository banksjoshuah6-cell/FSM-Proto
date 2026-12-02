"use server";

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { schema, type Db } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit, ownedId } from "@/lib/dal";
import { round } from "@/lib/domain/inventory";
import { fields, isUuid, optionalMoney, text } from "@/lib/validation";

const PATH = "/inventory";

/**
 * A quantity typed into a form.
 *
 * Signed on purpose for adjustments — "-2" is how you say two walked off — but
 * never zero, because a movement of nothing is a row that explains nothing.
 */
const quantityField = z
  .string()
  .trim()
  .refine((v) => Number.isFinite(Number(v)) && Number(v) !== 0, "Enter how many, e.g. 4 or -2.")
  .transform((v) => round(Number(v)));

const positiveQuantityField = z
  .string()
  .trim()
  .refine((v) => Number.isFinite(Number(v)) && Number(v) > 0, "Enter how many, e.g. 4.")
  .transform((v) => round(Number(v)));

/**
 * Checks a stock location belongs to this organization.
 *
 * The composite foreign keys would refuse a stolen id at the database, but as a
 * constraint violation. Checking here turns that into a sentence.
 */
async function ownedStockLocation(db: Db, orgId: string, id: string | null): Promise<string | null> {
  return ownedId(db, orgId, schema.stockLocations, id);
}

/** The item, if this organization owns it and actually keeps stock of it. */
async function stockableItem(db: Db, orgId: string, id: string | null) {
  if (!id || !isUuid(id)) return null;
  const [row] = await db
    .select({ id: schema.priceBookItems.id, name: schema.priceBookItems.name, unitCostCents: schema.priceBookItems.unitCostCents })
    .from(schema.priceBookItems)
    .where(
      and(
        eq(schema.priceBookItems.organizationId, orgId),
        eq(schema.priceBookItems.id, id),
        eq(schema.priceBookItems.stockTracked, true),
      ),
    )
    .limit(1);
  return row ?? null;
}

const LocationSchema = z.object({
  name: z.string().trim().min(2, "Name it, e.g. Main warehouse or J. Rivera's van.").max(80),
  kind: z.enum(schema.stockLocationKind.enumValues),
  technicianId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  locationId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  notes: text(500),
});

export async function saveStockLocation(
  stockLocationId: string | null,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = LocationSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const l = parsed.data;

  const technicianId = await ownedId(db, ctx.orgId, schema.technicians, l.technicianId);
  if (l.technicianId && !technicianId) return { error: "That technician doesn't exist.", values };
  const locationId = await ownedId(db, ctx.orgId, schema.locations, l.locationId);
  if (l.locationId && !locationId) return { error: "That site doesn't exist.", values };

  // A warehouse has no driver, so clearing it here stops a kind change leaving
  // a stale technician attached to a building.
  const row = {
    name: l.name,
    kind: l.kind,
    technicianId: l.kind === "van" ? technicianId : null,
    locationId: l.kind === "warehouse" ? locationId : null,
    notes: l.notes,
  };

  if (stockLocationId) {
    if (!isUuid(stockLocationId)) return { error: "That place doesn't exist.", values };
    const [updated] = await db
      .update(schema.stockLocations)
      .set(row)
      .where(and(eq(schema.stockLocations.organizationId, ctx.orgId), eq(schema.stockLocations.id, stockLocationId)))
      .returning({ id: schema.stockLocations.id });
    if (!updated) return { error: "That place doesn't exist.", values };
    await logAudit(db, ctx, `Updated stock location “${l.name}”`, { type: "stock_location", id: updated.id });
  } else {
    const [created] = await db
      .insert(schema.stockLocations)
      .values({ organizationId: ctx.orgId, ...row })
      .returning({ id: schema.stockLocations.id });
    await logAudit(db, ctx, `Added stock location “${l.name}”`, { type: "stock_location", id: created.id });
  }

  revalidatePath(`${PATH}/locations`);
  if (stockLocationId) revalidatePath(`${PATH}/locations/${stockLocationId}`);
  revalidatePath(PATH);
  return { ok: `Saved “${l.name}”.` };
}

export async function setStockLocationActive(stockLocationId: string, active: boolean): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(stockLocationId)) return;
  // Coerced, not trusted: the argument arrives from the client as JSON.
  active = active === true;
  const [row] = await db
    .update(schema.stockLocations)
    .set({ active })
    .where(and(eq(schema.stockLocations.organizationId, ctx.orgId), eq(schema.stockLocations.id, stockLocationId)))
    .returning({ name: schema.stockLocations.name });
  if (!row) return;
  await logAudit(db, ctx, `${active ? "Reopened" : "Retired"} stock location “${row.name}”`, {
    type: "stock_location",
    id: stockLocationId,
  });
  revalidatePath(`${PATH}/locations`);
}

const MovementSchema = z.object({
  stockLocationId: z.string().trim(),
  quantity: quantityField,
  unitCost: optionalMoney,
  note: text(500),
});

/**
 * Stock in, or a count put right.
 *
 * One action for both, because they are the same write: a signed quantity
 * against a place, with a reason. Receiving is a positive one and a correction
 * after a count is usually a negative one.
 */
export async function recordMovement(
  reason: "receipt" | "adjustment",
  priceBookItemId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (reason !== "receipt" && reason !== "adjustment") return { error: "That isn't a kind of movement." };
  const values = fields(formData);
  const parsed = MovementSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const m = parsed.data;

  const stockLocationId = await ownedStockLocation(db, ctx.orgId, m.stockLocationId);
  if (!stockLocationId) return { error: "That place doesn't exist.", values };
  const item = await stockableItem(db, ctx.orgId, priceBookItemId);
  if (!item) return { error: "That part isn't one you keep stock of.", values };

  await db.insert(schema.stockMovements).values({
    organizationId: ctx.orgId,
    stockLocationId,
    priceBookItemId: item.id,
    quantity: m.quantity,
    reason,
    // The cost of this particular lot, falling back to what the item usually
    // costs. Recorded now because it cannot be reconstructed later.
    unitCostCents: m.unitCost ?? item.unitCostCents,
    note: m.note,
    createdByUserId: ctx.userId,
  });

  await logAudit(
    db,
    ctx,
    `${reason === "receipt" ? "Received" : "Adjusted"} ${m.quantity} × “${item.name}”`,
    { type: "price_book_item", id: item.id },
  );
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${item.id}`);
  return { ok: reason === "receipt" ? "Stock received." : "Count adjusted." };
}

const TransferSchema = z.object({
  fromStockLocationId: z.string().trim(),
  toStockLocationId: z.string().trim(),
  quantity: positiveQuantityField,
  note: text(500),
});

/**
 * Moves stock between two places.
 *
 * Two rows sharing a transferGroupId rather than one row with a from and a to:
 * a movement belongs to exactly one place, and a single-row transfer would make
 * every balance query special-case it. They are written in one transaction, so
 * stock is never briefly in both places or in neither.
 */
export async function recordTransfer(
  priceBookItemId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = TransferSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const t = parsed.data;

  if (t.fromStockLocationId === t.toStockLocationId) {
    return { error: "Pick two different places.", values };
  }
  const from = await ownedStockLocation(db, ctx.orgId, t.fromStockLocationId);
  if (!from) return { error: "That place doesn't exist.", values };
  const to = await ownedStockLocation(db, ctx.orgId, t.toStockLocationId);
  if (!to) return { error: "That place doesn't exist.", values };
  const item = await stockableItem(db, ctx.orgId, priceBookItemId);
  if (!item) return { error: "That part isn't one you keep stock of.", values };

  const transferGroupId = randomUUID();
  await db.insert(schema.stockMovements).values([
    {
      organizationId: ctx.orgId,
      stockLocationId: from,
      priceBookItemId: item.id,
      quantity: -t.quantity,
      reason: "transfer" as const,
      unitCostCents: item.unitCostCents,
      transferGroupId,
      note: t.note,
      createdByUserId: ctx.userId,
    },
    {
      organizationId: ctx.orgId,
      stockLocationId: to,
      priceBookItemId: item.id,
      quantity: t.quantity,
      reason: "transfer" as const,
      unitCostCents: item.unitCostCents,
      transferGroupId,
      note: t.note,
      createdByUserId: ctx.userId,
    },
  ]);

  await logAudit(db, ctx, `Transferred ${t.quantity} × “${item.name}”`, { type: "price_book_item", id: item.id });
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${item.id}`);
  return { ok: "Stock moved." };
}

// --- the same three writes, but from a place rather than from an item -------
//
// Stocking a van and chasing one part are different jobs. From the item page
// the item is known and the place is chosen; from a van's page it is the other
// way round. Rather than two sets of rules, these bind the place and validate
// the item out of the form, reusing the same ownership checks.

const AtLocationSchema = z.object({
  priceBookItemId: z.string().trim(),
  quantity: quantityField,
  unitCost: optionalMoney,
  note: text(500),
});

export async function recordMovementAtLocation(
  reason: "receipt" | "adjustment",
  stockLocationId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (reason !== "receipt" && reason !== "adjustment") return { error: "That isn't a kind of movement." };
  const values = fields(formData);
  const parsed = AtLocationSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const m = parsed.data;

  const place = await ownedStockLocation(db, ctx.orgId, stockLocationId);
  if (!place) return { error: "That place doesn't exist.", values };
  const item = await stockableItem(db, ctx.orgId, m.priceBookItemId);
  if (!item) return { error: "Pick a part you keep stock of.", values };

  await db.insert(schema.stockMovements).values({
    organizationId: ctx.orgId,
    stockLocationId: place,
    priceBookItemId: item.id,
    quantity: m.quantity,
    reason,
    unitCostCents: m.unitCost ?? item.unitCostCents,
    note: m.note,
    createdByUserId: ctx.userId,
  });

  await logAudit(
    db,
    ctx,
    `${reason === "receipt" ? "Received" : "Adjusted"} ${m.quantity} × “${item.name}”`,
    { type: "price_book_item", id: item.id },
  );
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${item.id}`);
  revalidatePath(`${PATH}/locations/${place}`);
  return { ok: reason === "receipt" ? "Stock added." : "Count adjusted." };
}

const TransferFromSchema = z.object({
  priceBookItemId: z.string().trim(),
  toStockLocationId: z.string().trim(),
  quantity: positiveQuantityField,
  note: text(500),
});

/** Moves stock out of this place, into another. */
export async function recordTransferFrom(
  fromStockLocationId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = TransferFromSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const t = parsed.data;

  if (fromStockLocationId === t.toStockLocationId) return { error: "Pick a different place to send it to.", values };
  const from = await ownedStockLocation(db, ctx.orgId, fromStockLocationId);
  if (!from) return { error: "That place doesn't exist.", values };
  const to = await ownedStockLocation(db, ctx.orgId, t.toStockLocationId);
  if (!to) return { error: "That place doesn't exist.", values };
  const item = await stockableItem(db, ctx.orgId, t.priceBookItemId);
  if (!item) return { error: "Pick a part you keep stock of.", values };

  const transferGroupId = randomUUID();
  await db.insert(schema.stockMovements).values([
    {
      organizationId: ctx.orgId,
      stockLocationId: from,
      priceBookItemId: item.id,
      quantity: -t.quantity,
      reason: "transfer" as const,
      unitCostCents: item.unitCostCents,
      transferGroupId,
      note: t.note,
      createdByUserId: ctx.userId,
    },
    {
      organizationId: ctx.orgId,
      stockLocationId: to,
      priceBookItemId: item.id,
      quantity: t.quantity,
      reason: "transfer" as const,
      unitCostCents: item.unitCostCents,
      transferGroupId,
      note: t.note,
      createdByUserId: ctx.userId,
    },
  ]);

  await logAudit(db, ctx, `Transferred ${t.quantity} × “${item.name}”`, { type: "price_book_item", id: item.id });
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${item.id}`);
  revalidatePath(`${PATH}/locations/${from}`);
  revalidatePath(`${PATH}/locations/${to}`);
  return { ok: "Stock moved." };
}
