"use server";

import { and, asc, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { schema, type Db } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { benchmarkLine, isUniqueViolation } from "@/lib/benchmarking";
import { authorize, logAudit } from "@/lib/dal";
import { auditQuote } from "@/lib/domain/benchmark";
import { todayIso } from "@/lib/domain/dates";
import { formatMoney, parseMoneyToCents } from "@/lib/domain/money";
import { listPriceBook } from "@/lib/queries";
import { fields, isUuid, optionalMoney, requiredDate, requiredMoney, text } from "@/lib/validation";

const LineSchema = z.object({
  description: z.string().trim().min(1, "Each line needs a description.").max(300),
  kind: z.enum(["part", "labor", "travel", "other"]),
  quantity: z.coerce.number({ error: "Quantity must be a number." }).positive("Quantity must be more than 0.").max(100_000),
  amount: z
    .string()
    .trim()
    .refine((v) => (parseMoneyToCents(v) ?? -1) >= 0, "Each line needs a dollar amount.")
    .transform((v) => parseMoneyToCents(v) as number),
});

const RecordSchema = z.object({
  assetId: z.string().refine(isUuid, "Pick an asset."),
  kind: z.enum(["quote", "invoice"]),
  vendorName: z.string().trim().min(1, "Enter the vendor's name.").max(160),
  docNumber: text(80),
  issuedOn: requiredDate,
  description: text(1000),
  invoiceStatus: z.enum(["unpaid", "paid"]).optional(),
  total: optionalMoney,
});

function parseLines(raw: string | undefined): { lines?: z.infer<typeof LineSchema>[]; error?: string } {
  if (!raw) return { lines: [] };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { error: "The line items couldn't be read. Reload the page and try again." };
  }
  const parsed = z.array(LineSchema).max(200).safeParse(data);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the line items." };
  return { lines: parsed.data };
}

function refresh() {
  revalidatePath("/", "layout");
}

async function ownedRecord(db: Db, orgId: string, recordId: string) {
  if (!isUuid(recordId)) return null;
  const [row] = await db
    .select({ record: schema.serviceRecords, assetName: schema.assets.name, category: schema.assets.category })
    .from(schema.serviceRecords)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.serviceRecords.assetId))
    .where(and(eq(schema.serviceRecords.organizationId, orgId), eq(schema.serviceRecords.id, recordId)))
    .limit(1);
  return row ?? null;
}

export async function createRecord(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = RecordSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const { lines, error } = parseLines(values.lines);
  if (error || !lines) return { error, values };
  const r = parsed.data;
  if (lines.length === 0 && r.total === null) return { fieldErrors: { total: ["Enter the total, or add line items."] }, values };

  const [asset] = await db
    .select({ id: schema.assets.id, name: schema.assets.name, category: schema.assets.category })
    .from(schema.assets)
    .where(and(eq(schema.assets.organizationId, ctx.orgId), eq(schema.assets.id, r.assetId), isNull(schema.assets.archivedAt)))
    .limit(1);
  if (!asset) return { fieldErrors: { assetId: ["Pick an asset."] }, values };

  const priceBook = await listPriceBook(db, ctx.orgId);
  const lineRows = lines.map((l, position) => ({
    organizationId: ctx.orgId,
    position,
    description: l.description,
    kind: l.kind,
    quantity: l.quantity,
    amountCents: l.amount,
    ...benchmarkLine(l, asset.category, priceBook, r.description),
  }));
  const totalCents = lines.length ? lineRows.reduce((s, l) => s + l.amountCents, 0) : r.total!;

  let recordId: string;
  try {
    recordId = await db.transaction(async (tx) => {
      const [record] = await tx
        .insert(schema.serviceRecords)
        .values({
          organizationId: ctx.orgId,
          assetId: asset.id,
          kind: r.kind,
          status: r.kind === "quote" ? "pending" : (r.invoiceStatus ?? "unpaid"),
          vendorName: r.vendorName,
          docNumber: r.docNumber || null,
          issuedOn: r.issuedOn,
          description: r.description,
          totalCents,
          originalTotalCents: totalCents,
        })
        .returning({ id: schema.serviceRecords.id });
      if (lineRows.length) await tx.insert(schema.lineItems).values(lineRows.map((l) => ({ ...l, recordId: record.id })));
      return record.id;
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { error: `${r.vendorName} ${r.kind} #${r.docNumber} is already recorded.`, values };
    throw e;
  }

  await logAudit(db, ctx, `Added ${formatMoney(totalCents)} ${r.kind} from ${r.vendorName} for “${asset.name}”`, { type: "record", id: recordId });
  refresh();
  redirect(`/records/${recordId}`);
}

export async function decideQuote(recordId: string, decision: "approved" | "declined"): Promise<void> {
  const { ctx, db } = await authorize("manager");
  // The type on `decision` is not a runtime check. Only the two outcomes a
  // quote can actually be given may reach the database from here.
  if (decision !== "approved" && decision !== "declined") return;
  const row = await ownedRecord(db, ctx.orgId, recordId);
  if (!row || row.record.kind !== "quote" || row.record.status !== "pending") return;
  await db
    .update(schema.serviceRecords)
    .set({ status: decision, decidedByUserId: ctx.userId, decidedAt: new Date() })
    .where(eq(schema.serviceRecords.id, recordId));
  await logAudit(
    db,
    ctx,
    `${decision === "approved" ? "Approved" : "Declined"} ${formatMoney(row.record.totalCents)} quote from ${row.record.vendorName} for “${row.assetName}”`,
    { type: "record", id: recordId },
  );
  refresh();
}

export async function markInvoicePaid(recordId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  const row = await ownedRecord(db, ctx.orgId, recordId);
  if (!row || row.record.kind !== "invoice" || row.record.status !== "unpaid") return;
  await db
    .update(schema.serviceRecords)
    .set({ status: "paid", decidedByUserId: ctx.userId, decidedAt: new Date() })
    .where(eq(schema.serviceRecords.id, recordId));
  await logAudit(db, ctx, `Marked ${formatMoney(row.record.totalCents)} invoice from ${row.record.vendorName} paid`, { type: "record", id: recordId });
  refresh();
}

export async function challengeQuote(recordId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  const row = await ownedRecord(db, ctx.orgId, recordId);
  if (!row || row.record.kind !== "quote" || row.record.status !== "pending") return;
  const lines = await db.select().from(schema.lineItems).where(eq(schema.lineItems.recordId, recordId)).orderBy(asc(schema.lineItems.position));
  const audit = auditQuote(lines, row.record.totalCents);
  if (audit.overCents <= 0) return;
  const target = audit.benchHighCents + audit.unbenchmarkedCents;
  await db
    .update(schema.serviceRecords)
    .set({ challengedAt: new Date(), challengeTargetCents: target })
    .where(eq(schema.serviceRecords.id, recordId));
  await logAudit(db, ctx, `Challenged ${row.record.vendorName} quote for “${row.assetName}” (target ${formatMoney(target)})`, { type: "record", id: recordId });
  refresh();
}

const RevisedSchema = z.object({ newTotal: requiredMoney });

/** The vendor came back with a lower price: update the quote and log the difference as savings. */
export async function logRevisedPrice(recordId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = RevisedSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const row = await ownedRecord(db, ctx.orgId, recordId);
  if (!row || row.record.kind !== "quote" || row.record.status !== "pending") return { error: "Only pending quotes can be revised." };
  const newTotal = parsed.data.newTotal;
  if (newTotal >= row.record.totalCents) return { fieldErrors: { newTotal: [`Enter less than the current ${formatMoney(row.record.totalCents)}.`] }, values };

  const saved = row.record.totalCents - newTotal;
  await db.transaction(async (tx) => {
    await tx.update(schema.serviceRecords).set({ totalCents: newTotal }).where(eq(schema.serviceRecords.id, recordId));
    await tx.insert(schema.savingsEntries).values({
      organizationId: ctx.orgId,
      type: "quote_negotiated",
      amountCents: saved,
      occurredOn: todayIso(),
      assetId: row.record.assetId,
      recordId,
      note: `${row.record.vendorName} revised the quote from ${formatMoney(row.record.totalCents)} to ${formatMoney(newTotal)}.`,
      createdByUserId: ctx.userId,
    });
  });
  await logAudit(db, ctx, `Logged ${formatMoney(saved)} negotiated off ${row.record.vendorName} quote for “${row.assetName}”`, { type: "record", id: recordId });
  refresh();
  return { ok: `Saved ${formatMoney(saved)}. It's in the savings ledger.` };
}

export async function startWarrantyClaim(recordId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  const row = await ownedRecord(db, ctx.orgId, recordId);
  if (!row || row.record.warrantyClaim !== "none") return;
  await db.update(schema.serviceRecords).set({ warrantyClaim: "submitted" }).where(eq(schema.serviceRecords.id, recordId));
  await logAudit(db, ctx, `Started a warranty claim on ${row.record.vendorName} ${row.record.kind} for “${row.assetName}”`, { type: "record", id: recordId });
  refresh();
}

const ClaimSchema = z.object({
  outcome: z.enum(["recovered", "denied"]),
  amount: optionalMoney,
});

export async function resolveWarrantyClaim(recordId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = ClaimSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const row = await ownedRecord(db, ctx.orgId, recordId);
  if (!row || row.record.warrantyClaim !== "submitted") return { error: "There's no open claim on this record." };
  const { outcome, amount } = parsed.data;

  if (outcome === "denied") {
    await db.update(schema.serviceRecords).set({ warrantyClaim: "denied" }).where(eq(schema.serviceRecords.id, recordId));
    await logAudit(db, ctx, `Warranty claim denied for “${row.assetName}”`, { type: "record", id: recordId });
    refresh();
    return { ok: "Claim marked denied." };
  }

  if (!amount) return { fieldErrors: { amount: ["Enter how much the warranty covered."] }, values };
  if (amount > row.record.totalCents) return { fieldErrors: { amount: [`That's more than the ${formatMoney(row.record.totalCents)} total.`] }, values };

  const fullyCovered = row.record.kind === "quote" && row.record.status === "pending" && amount >= row.record.totalCents;
  await db.transaction(async (tx) => {
    await tx
      .update(schema.serviceRecords)
      .set({
        warrantyClaim: "recovered",
        // A quote the warranty covers in full doesn't need to be approved and paid.
        ...(fullyCovered ? { status: "declined" as const, decidedByUserId: ctx.userId, decidedAt: new Date() } : {}),
      })
      .where(eq(schema.serviceRecords.id, recordId));
    await tx.insert(schema.savingsEntries).values({
      organizationId: ctx.orgId,
      type: "warranty_recovered",
      amountCents: amount,
      occurredOn: todayIso(),
      assetId: row.record.assetId,
      recordId,
      note: `Warranty covered ${formatMoney(amount)} of the ${row.record.vendorName} ${row.record.kind}.`,
      createdByUserId: ctx.userId,
    });
  });
  await logAudit(db, ctx, `Recovered ${formatMoney(amount)} under warranty for “${row.assetName}”`, { type: "record", id: recordId });
  refresh();
  return { ok: `${formatMoney(amount)} recovered and added to the savings ledger.` };
}

const BenchSchema = z
  .object({
    low: requiredMoney,
    high: requiredMoney,
    addToPriceBook: z.string().optional().transform((v) => v === "on"),
  })
  .refine((b) => b.low <= b.high, { message: "Low can't be more than high.", path: ["high"] });

/** Sets a line's fair-price range by hand, optionally saving it to the price book for next time. */
export async function setLineBenchmark(lineId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = BenchSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  if (!isUuid(lineId)) return { error: "Line not found." };

  const [line] = await db
    .select({ line: schema.lineItems, category: schema.assets.category })
    .from(schema.lineItems)
    .innerJoin(schema.serviceRecords, eq(schema.serviceRecords.id, schema.lineItems.recordId))
    .innerJoin(schema.assets, eq(schema.assets.id, schema.serviceRecords.assetId))
    .where(and(eq(schema.lineItems.organizationId, ctx.orgId), eq(schema.lineItems.id, lineId)))
    .limit(1);
  if (!line) return { error: "Line not found." };

  const { low, high, addToPriceBook } = parsed.data;
  await db
    .update(schema.lineItems)
    .set({ benchLowCents: low, benchHighCents: high, benchSource: "manual", priceBookItemId: null })
    .where(eq(schema.lineItems.id, lineId));

  if (addToPriceBook) {
    const qty = line.line.quantity > 0 ? line.line.quantity : 1;
    await db.insert(schema.priceBookItems).values({
      organizationId: ctx.orgId,
      name: line.line.description.slice(0, 120),
      kind: line.line.kind,
      category: line.category,
      unit: line.line.kind === "labor" ? "hour" : line.line.kind === "travel" ? "trip" : "each",
      lowCents: Math.round(low / qty),
      highCents: Math.round(high / qty),
    });
  }
  await logAudit(db, ctx, `Set fair range ${formatMoney(low)}–${formatMoney(high)} on “${line.line.description}”`, { type: "record", id: line.line.recordId });
  refresh();
  return { ok: addToPriceBook ? "Range saved and added to the price book." : "Range saved." };
}

export async function deleteRecord(recordId: string): Promise<void> {
  const { ctx, db } = await authorize("admin");
  const row = await ownedRecord(db, ctx.orgId, recordId);
  if (!row) return;
  await db.delete(schema.serviceRecords).where(eq(schema.serviceRecords.id, recordId));
  await logAudit(db, ctx, `Deleted ${formatMoney(row.record.totalCents)} ${row.record.kind} from ${row.record.vendorName} for “${row.assetName}”`);
  refresh();
  redirect(`/assets/${row.record.assetId}`);
}
