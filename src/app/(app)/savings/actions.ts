"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { schema } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit } from "@/lib/dal";
import { formatMoney } from "@/lib/domain/money";
import { SAVINGS_TYPE_LABEL } from "@/lib/labels";
import { fields, isUuid, requiredDate, requiredMoney } from "@/lib/validation";

const EntrySchema = z.object({
  type: z.enum(["quote_negotiated", "warranty_recovered", "repair_avoided", "duplicate_prevented", "other"]),
  amount: requiredMoney.refine((v) => v > 0, "Enter an amount above $0."),
  occurredOn: requiredDate,
  assetId: z.string().optional(),
  note: z.string().trim().min(3, "Say what was saved and how, so finance can verify it.").max(1000),
});

export async function addSavingsEntry(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = EntrySchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const e = parsed.data;

  let assetId: string | null = null;
  if (isUuid(e.assetId)) {
    const [asset] = await db
      .select({ id: schema.assets.id })
      .from(schema.assets)
      .where(and(eq(schema.assets.organizationId, ctx.orgId), eq(schema.assets.id, e.assetId)))
      .limit(1);
    assetId = asset?.id ?? null;
  }

  await db.insert(schema.savingsEntries).values({
    organizationId: ctx.orgId,
    type: e.type,
    amountCents: e.amount,
    occurredOn: e.occurredOn,
    assetId,
    note: e.note,
    createdByUserId: ctx.userId,
  });
  await logAudit(db, ctx, `Logged ${formatMoney(e.amount)} savings (${SAVINGS_TYPE_LABEL[e.type]})`);
  revalidatePath("/", "layout");
  return { ok: `${formatMoney(e.amount)} added to the ledger.` };
}

export async function deleteSavingsEntry(entryId: string): Promise<void> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(entryId)) return;
  const [entry] = await db
    .delete(schema.savingsEntries)
    .where(and(eq(schema.savingsEntries.organizationId, ctx.orgId), eq(schema.savingsEntries.id, entryId)))
    .returning({ amountCents: schema.savingsEntries.amountCents, type: schema.savingsEntries.type });
  if (entry) await logAudit(db, ctx, `Removed ${formatMoney(entry.amountCents)} savings entry (${SAVINGS_TYPE_LABEL[entry.type]})`);
  revalidatePath("/", "layout");
}
