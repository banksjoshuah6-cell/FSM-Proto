"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { schema } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { rebenchmarkOpenQuotes } from "@/lib/benchmarking";
import { authorize, logAudit } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { formatMoney } from "@/lib/domain/money";
import { fields, isUuid, requiredMoney, text } from "@/lib/validation";

const ItemSchema = z
  .object({
    name: z.string().trim().min(2, "Name the part or service, e.g. Blower motor.").max(120),
    kind: z.enum(["part", "labor", "travel", "other"]),
    category: z
      .string()
      .optional()
      .transform((v) => (v && CATEGORY_NAMES.includes(v) ? v : null)),
    unit: z.enum(["each", "hour", "trip", "job"]),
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
    lowCents: i.low,
    highCents: i.high,
    keywords: i.keywords,
    notes: i.notes,
  });
  const updated = await rebenchmarkOpenQuotes(db, ctx.orgId);
  await logAudit(db, ctx, `Added “${i.name}” to the price book (${formatMoney(i.low)}–${formatMoney(i.high)} per ${i.unit})`);
  revalidatePath("/", "layout");
  return { ok: `Added. ${updated ? `${updated} line${updated === 1 ? "" : "s"} on open quotes now have a range.` : ""}` };
}

export async function deletePriceBookItem(itemId: string): Promise<void> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(itemId)) return;
  const [item] = await db
    .delete(schema.priceBookItems)
    .where(and(eq(schema.priceBookItems.organizationId, ctx.orgId), eq(schema.priceBookItems.id, itemId)))
    .returning({ name: schema.priceBookItems.name });
  if (!item) return;
  await rebenchmarkOpenQuotes(db, ctx.orgId);
  await logAudit(db, ctx, `Removed “${item.name}” from the price book`);
  revalidatePath("/", "layout");
}

export async function recheckOpenQuotes(): Promise<void> {
  const { ctx, db } = await authorize("admin");
  const updated = await rebenchmarkOpenQuotes(db, ctx.orgId);
  await logAudit(db, ctx, `Re-checked open quotes against the price book (${updated} lines updated)`);
  revalidatePath("/", "layout");
}
