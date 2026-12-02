"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { schema } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { formatMoney } from "@/lib/domain/money";
import { fields, isUuid, optionalMoney, requiredMoney, text } from "@/lib/validation";

const ItemSchema = z
  .object({
    name: z.string().trim().min(2, "Name the part or service, e.g. Blower motor.").max(120),
    kind: z.enum(["part", "labor", "travel", "other"]),
    category: z
      .string()
      .optional()
      .transform((v) => (v && CATEGORY_NAMES.includes(v) ? v : null)),
    unit: z.enum(["each", "hour", "trip", "job"]),
    sku: text(60),
    // What you pay. Optional, because labour and travel rows have no cost and
    // plenty of parts are priced before anybody has sourced them.
    cost: optionalMoney,
    stockTracked: z
      .string()
      .optional()
      .transform((v) => v === "on" || v === "true"),
    low: requiredMoney,
    high: requiredMoney,
    keywords: text(300),
    notes: text(500),
  })
  .refine((i) => i.low <= i.high, { message: "Low can't be more than high.", path: ["high"] });

export async function addPriceBookItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const values = fields(formData);
  const parsed = ItemSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const i = parsed.data;
  await db.insert(schema.priceBookItems).values({
    organizationId: ctx.orgId,
    name: i.name,
    kind: i.kind,
    category: i.category,
    unit: i.unit,
    sku: i.sku || null,
    unitCostCents: i.cost,
    // Only a part can be stocked. Labour and travel live in this table too, and
    // a balance against an hour is meaningless.
    stockTracked: i.kind === "part" && i.stockTracked,
    lowCents: i.low,
    highCents: i.high,
    keywords: i.keywords,
    notes: i.notes,
  });
  await logAudit(db, ctx, `Added “${i.name}” to the price book (${formatMoney(i.low)}–${formatMoney(i.high)} per ${i.unit})`);
  revalidatePath("/", "layout");
  return { ok: `Added “${i.name}” to the price book.` };
}

/**
 * Corrects an item in place.
 *
 * Until stock existed the only way to fix a price was to delete the row and add
 * it again, which silently nulled price_book_item_id on every visit part, quote
 * line and sales order line that referenced it — the history survived but
 * stopped pointing anywhere. With stock movements hanging off the item that
 * would also strand every balance, so correcting has to be an update.
 */
export async function updatePriceBookItem(itemId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(itemId)) return { error: "That item doesn't exist." };
  const values = fields(formData);
  const parsed = ItemSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const i = parsed.data;

  const [updated] = await db
    .update(schema.priceBookItems)
    .set({
      name: i.name,
      kind: i.kind,
      category: i.category,
      unit: i.unit,
      sku: i.sku || null,
      unitCostCents: i.cost,
      stockTracked: i.kind === "part" && i.stockTracked,
      lowCents: i.low,
      highCents: i.high,
      keywords: i.keywords,
      notes: i.notes,
    })
    .where(and(eq(schema.priceBookItems.organizationId, ctx.orgId), eq(schema.priceBookItems.id, itemId)))
    .returning({ id: schema.priceBookItems.id });
  if (!updated) return { error: "That item doesn't exist.", values };

  await logAudit(db, ctx, `Updated “${i.name}” in the price book`, { type: "price_book_item", id: itemId });
  revalidatePath("/", "layout");
  return { ok: `Saved “${i.name}”.` };
}

export async function deletePriceBookItem(itemId: string): Promise<void> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(itemId)) return;
  const [item] = await db
    .delete(schema.priceBookItems)
    .where(and(eq(schema.priceBookItems.organizationId, ctx.orgId), eq(schema.priceBookItems.id, itemId)))
    .returning({ name: schema.priceBookItems.name });
  if (!item) return;
  await logAudit(db, ctx, `Removed “${item.name}” from the price book`);
  revalidatePath("/", "layout");
}

