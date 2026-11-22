"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { schema, type Db } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit, ownedId } from "@/lib/dal";
import { todayIso } from "@/lib/domain/dates";
import { canTransitionQuote, formatQuoteNumber, quoteLinesFromDeficiency } from "@/lib/domain/quotes";
import { DEFAULT_VISIT_MINUTES, formatWorkOrderNumber } from "@/lib/domain/work-orders";
import { canTransitionDeficiency } from "@/lib/domain/pricing";
import { fields, isUuid, optionalDate, optionalMoney, text } from "@/lib/validation";

const PATH = "/quotes";

/**
 * Only a draft can be changed.
 *
 * A sent quote is frozen on purpose. The customer is looking at the numbers
 * that left this office, and if the lines could still be edited underneath
 * them, an approval would be against a document that no longer exists. The way
 * to revise is deliberate and visible: pull it back to draft, change it, send
 * it again. A decided quote is a record of what somebody agreed to and is
 * never editable.
 */
function editable(status: string): boolean {
  return status === "draft";
}

async function loadQuote(db: Db, orgId: string, quoteId: string) {
  const [row] = await db
    .select({
      id: schema.quotes.id,
      number: schema.quotes.number,
      title: schema.quotes.title,
      status: schema.quotes.status,
      customerId: schema.quotes.customerId,
      locationId: schema.quotes.locationId,
      assetId: schema.quotes.assetId,
      deficiencyId: schema.quotes.deficiencyId,
      summary: schema.quotes.summary,
      raisedWorkOrderId: schema.quotes.raisedWorkOrderId,
    })
    .from(schema.quotes)
    .where(and(eq(schema.quotes.organizationId, orgId), eq(schema.quotes.id, quoteId)))
    .limit(1);
  return row ?? null;
}

/** The quote a line belongs to, so an edit to a decided quote can be refused. */
async function quoteOfLine(db: Db, orgId: string, lineId: string) {
  const [row] = await db
    .select({ quoteId: schema.quoteLines.quoteId, status: schema.quotes.status })
    .from(schema.quoteLines)
    .innerJoin(schema.quotes, eq(schema.quotes.id, schema.quoteLines.quoteId))
    .where(and(eq(schema.quoteLines.organizationId, orgId), eq(schema.quoteLines.id, lineId)))
    .limit(1);
  return row ?? null;
}

const QuoteSchema = z.object({
  title: z.string().trim().min(3, "Say what the work is.").max(160),
  customerId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  locationId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  assetId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
  summary: text(4000),
  validUntil: optionalDate,
});

/**
 * Checks the ids on the form against this organization, and makes the site and
 * the customer agree.
 *
 * Same reasoning as the work order form: a `<select>` only ever offers rows
 * this organization owns, but the id arrives in a post and a post is whatever
 * the sender typed. The composite foreign keys would refuse a stolen id at the
 * database, but as a constraint violation — a clear message is better.
 */
async function resolveQuoteContext(
  db: Db,
  orgId: string,
  input: { customerId: string | null; locationId: string | null; assetId: string | null },
): Promise<{ customerId: string | null; locationId: string | null; assetId: string | null } | string> {
  let { customerId } = input;
  const { locationId, assetId } = input;

  if (locationId) {
    const [site] = await db
      .select({ customerId: schema.locations.customerId })
      .from(schema.locations)
      .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.id, locationId)))
      .limit(1);
    if (!site) return "That site doesn't exist.";
    // The site decides the customer, exactly as it does on a work order.
    customerId = site.customerId;
  } else if (customerId) {
    if (!(await ownedId(db, orgId, schema.customers, customerId))) return "That customer doesn't exist.";
  }

  if (assetId && !(await ownedId(db, orgId, schema.assets, assetId))) return "That equipment doesn't exist.";

  return { customerId, locationId, assetId };
}

/** Allocates the next quote number against the organization row, inside a transaction. */
async function nextQuoteNumber(tx: Db, orgId: string): Promise<string> {
  const [org] = await tx
    .update(schema.organizations)
    .set({ quoteSeq: sql`${schema.organizations.quoteSeq} + 1` })
    .where(eq(schema.organizations.id, orgId))
    .returning({ seq: schema.organizations.quoteSeq });
  return formatQuoteNumber(org.seq);
}

export async function createQuote(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = QuoteSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const q = parsed.data;

  const resolved = await resolveQuoteContext(db, ctx.orgId, q);
  if (typeof resolved === "string") return { error: resolved, values };

  const created = await db.transaction(async (tx) => {
    const [quote] = await tx
      .insert(schema.quotes)
      .values({
        organizationId: ctx.orgId,
        number: await nextQuoteNumber(tx as Db, ctx.orgId),
        ...resolved,
        title: q.title,
        summary: q.summary,
        validUntil: q.validUntil,
        status: "draft",
        createdByUserId: ctx.userId,
      })
      .returning({ id: schema.quotes.id, number: schema.quotes.number });
    return quote;
  });

  await logAudit(db, ctx, `Started quote ${created.number}`, { type: "quote", id: created.id });
  revalidatePath(PATH);
  redirect(`${PATH}/${created.id}`);
}

/**
 * Raises a quote from a technician's write-up, carrying over what they found.
 *
 * The deficiency moves to "quoted" in the same transaction, so the triage queue
 * and the quote can never disagree about whether this has been priced. The
 * technician's own estimate becomes the first line: it is a guess by whoever
 * actually looked at the equipment, which is a better starting point than an
 * empty quote, and the office can reprice it before sending.
 */
export async function quoteFromDeficiency(deficiencyId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(deficiencyId)) return;

  const [deficiency] = await db
    .select()
    .from(schema.deficiencies)
    .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, deficiencyId)))
    .limit(1);
  if (!deficiency || !canTransitionDeficiency(deficiency.status, "quoted")) return;

  // What the technician estimates is time; what an hour is worth is the
  // office's business, and it varies by customer.
  let laborRateCents: number | null = null;
  if (deficiency.customerId) {
    const [customer] = await db
      .select({ rate: schema.customers.defaultLaborRateCents })
      .from(schema.customers)
      .where(and(eq(schema.customers.organizationId, ctx.orgId), eq(schema.customers.id, deficiency.customerId)))
      .limit(1);
    laborRateCents = customer?.rate ?? null;
  }
  const drafts = quoteLinesFromDeficiency(deficiency, laborRateCents);

  const created = await db.transaction(async (tx) => {
    const [quote] = await tx
      .insert(schema.quotes)
      .values({
        organizationId: ctx.orgId,
        number: await nextQuoteNumber(tx as Db, ctx.orgId),
        customerId: deficiency.customerId,
        locationId: deficiency.locationId,
        assetId: deficiency.assetId,
        deficiencyId: deficiency.id,
        title: deficiency.title,
        summary: [deficiency.detail, deficiency.partsNeeded && `Parts needed: ${deficiency.partsNeeded}`]
          .filter(Boolean)
          .join("\n\n"),
        status: "draft",
        createdByUserId: ctx.userId,
      })
      .returning({ id: schema.quotes.id, number: schema.quotes.number });

    if (drafts.length) {
      await tx.insert(schema.quoteLines).values(
        drafts.map((draft, position) => ({
          organizationId: ctx.orgId,
          quoteId: quote.id,
          position,
          kind: draft.kind,
          description: draft.description,
          quantity: draft.quantity,
          unitPriceCents: draft.unitPriceCents,
        })),
      );
    }

    await tx
      .update(schema.deficiencies)
      .set({ status: "quoted" })
      .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, deficiencyId)));

    return quote;
  });

  await logAudit(db, ctx, `Raised quote ${created.number} from a deficiency`, { type: "quote", id: created.id });
  revalidatePath("/deficiencies");
  revalidatePath(PATH);
  redirect(`${PATH}/${created.id}`);
}

export async function updateQuote(quoteId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(quoteId)) return { error: "That quote doesn't exist." };
  const values = fields(formData);
  const parsed = QuoteSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const quote = await loadQuote(db, ctx.orgId, quoteId);
  if (!quote) return { error: "That quote doesn't exist.", values };
  if (!editable(quote.status)) return { error: "This quote has been sent. Pull it back to draft to change it.", values };

  const resolved = await resolveQuoteContext(db, ctx.orgId, parsed.data);
  if (typeof resolved === "string") return { error: resolved, values };

  await db
    .update(schema.quotes)
    .set({
      ...resolved,
      title: parsed.data.title,
      summary: parsed.data.summary,
      validUntil: parsed.data.validUntil,
    })
    .where(and(eq(schema.quotes.organizationId, ctx.orgId), eq(schema.quotes.id, quoteId)));

  await logAudit(db, ctx, `Updated quote ${quote.number}`, { type: "quote", id: quoteId });
  revalidatePath(`${PATH}/${quoteId}`);
  return { ok: "Saved." };
}

const LineSchema = z.object({
  description: z.string().trim().min(1, "Say what this is.").max(200),
  kind: z.enum(schema.lineKind.enumValues),
  quantity: z
    .string()
    .trim()
    .refine((v) => Number.isFinite(Number(v)) && Number(v) > 0, "Enter a quantity.")
    .transform(Number),
  unitPrice: optionalMoney,
  priceBookItemId: z.string().trim().optional().transform((v) => (v && isUuid(v) ? v : null)),
});

export async function addQuoteLine(quoteId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(quoteId)) return { error: "That quote doesn't exist." };
  const values = fields(formData);
  const parsed = LineSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const quote = await loadQuote(db, ctx.orgId, quoteId);
  if (!quote) return { error: "That quote doesn't exist.", values };
  if (!editable(quote.status)) return { error: "This quote has been sent. Pull it back to draft to change it.", values };

  // A price book id off the form is checked like any other: shape is not
  // ownership, and a line pointing at another company's price would show their
  // item on this document.
  const priceBookItemId = await ownedId(db, ctx.orgId, schema.priceBookItems, parsed.data.priceBookItemId);
  if (parsed.data.priceBookItemId && !priceBookItemId) return { error: "That price book item doesn't exist.", values };

  const [{ next }] = await db
    .select({ next: sql<number>`coalesce(max(${schema.quoteLines.position}), -1) + 1` })
    .from(schema.quoteLines)
    .where(and(eq(schema.quoteLines.organizationId, ctx.orgId), eq(schema.quoteLines.quoteId, quoteId)));

  await db.insert(schema.quoteLines).values({
    organizationId: ctx.orgId,
    quoteId,
    position: next,
    kind: parsed.data.kind,
    description: parsed.data.description,
    quantity: parsed.data.quantity,
    unitPriceCents: parsed.data.unitPrice ?? 0,
    priceBookItemId,
  });

  await logAudit(db, ctx, `Added a line to quote ${quote.number}`, { type: "quote", id: quoteId });
  revalidatePath(`${PATH}/${quoteId}`);
  return { ok: "Line added." };
}

export async function updateQuoteLine(lineId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(lineId)) return { error: "That line doesn't exist." };
  const values = fields(formData);
  const parsed = LineSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);

  const owner = await quoteOfLine(db, ctx.orgId, lineId);
  if (!owner) return { error: "That line doesn't exist.", values };
  if (!editable(owner.status)) return { error: "This quote has been sent. Pull it back to draft to change it.", values };

  const [row] = await db
    .update(schema.quoteLines)
    .set({
      description: parsed.data.description,
      kind: parsed.data.kind,
      quantity: parsed.data.quantity,
      unitPriceCents: parsed.data.unitPrice ?? 0,
    })
    .where(and(eq(schema.quoteLines.organizationId, ctx.orgId), eq(schema.quoteLines.id, lineId)))
    .returning({ quoteId: schema.quoteLines.quoteId });
  if (!row) return { error: "That line doesn't exist.", values };

  revalidatePath(`${PATH}/${row.quoteId}`);
  return { ok: "Line updated." };
}

export async function removeQuoteLine(lineId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(lineId)) return;
  const owner = await quoteOfLine(db, ctx.orgId, lineId);
  if (!owner || !editable(owner.status)) return;

  const [row] = await db
    .delete(schema.quoteLines)
    .where(and(eq(schema.quoteLines.organizationId, ctx.orgId), eq(schema.quoteLines.id, lineId)))
    .returning({ quoteId: schema.quoteLines.quoteId });
  if (!row) return;
  revalidatePath(`${PATH}/${row.quoteId}`);
}

const SentSchema = z.object({ sentToEmail: z.string().trim().max(200).optional().transform((v) => v ?? "") });

/**
 * Records that the quote has gone out.
 *
 * The app does not send it: the office pastes the prepared text into their own
 * mail client, from their own address, so the customer's reply lands where
 * somebody will read it. This is the button they press afterwards, and the
 * address is kept as typed because it may not be the customer's current one.
 */
export async function markQuoteSent(quoteId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(quoteId)) return { error: "That quote doesn't exist." };
  const parsed = SentSchema.safeParse(fields(formData));
  if (!parsed.success) return { error: "That email address doesn't look right." };

  const quote = await loadQuote(db, ctx.orgId, quoteId);
  if (!quote) return { error: "That quote doesn't exist." };
  if (!canTransitionQuote(quote.status, "sent")) return { error: "This quote can't be sent from here." };

  await db
    .update(schema.quotes)
    .set({ status: "sent", sentAt: new Date(), sentToEmail: parsed.data.sentToEmail })
    .where(and(eq(schema.quotes.organizationId, ctx.orgId), eq(schema.quotes.id, quoteId)));

  await logAudit(db, ctx, `Sent quote ${quote.number}${parsed.data.sentToEmail ? ` to ${parsed.data.sentToEmail}` : ""}`, {
    type: "quote",
    id: quoteId,
  });
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${quoteId}`);
  return { ok: "Marked as sent." };
}

const DecisionSchema = z.object({
  decidedByName: z.string().trim().max(120).optional().transform((v) => v ?? ""),
  decisionNote: text(2000),
});

/**
 * Writes down what the customer said.
 *
 * The answer arrives in somebody's inbox, so this is the only place it becomes
 * a fact the app knows. The name and note matter: an approval worth acting on
 * is one you can attribute months later when the invoice is argued about, and
 * "approved" on its own is not that.
 */
export async function recordQuoteDecision(
  quoteId: string,
  decision: "approved" | "declined",
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(quoteId)) return { error: "That quote doesn't exist." };
  if (decision !== "approved" && decision !== "declined") return { error: "That isn't a decision." };
  const parsed = DecisionSchema.safeParse(fields(formData));
  if (!parsed.success) return invalid(parsed.error, fields(formData));

  const quote = await loadQuote(db, ctx.orgId, quoteId);
  if (!quote) return { error: "That quote doesn't exist." };
  if (!canTransitionQuote(quote.status, decision)) {
    return { error: "This quote has already been answered." };
  }

  await db.transaction(async (tx) => {
    await tx
      .update(schema.quotes)
      .set({
        status: decision,
        decidedAt: new Date(),
        decidedByName: parsed.data.decidedByName,
        decisionNote: parsed.data.decisionNote,
      })
      .where(and(eq(schema.quotes.organizationId, ctx.orgId), eq(schema.quotes.id, quoteId)));

    // Keep the write-up this came from in step, so the triage queue stops
    // showing it as still waiting to be priced.
    if (quote.deficiencyId) {
      const [deficiency] = await tx
        .select({ status: schema.deficiencies.status })
        .from(schema.deficiencies)
        .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, quote.deficiencyId)))
        .limit(1);
      if (deficiency && canTransitionDeficiency(deficiency.status, decision)) {
        await tx
          .update(schema.deficiencies)
          .set({ status: decision, closedAt: decision === "declined" ? new Date() : null })
          .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, quote.deficiencyId)));
      }
    }
  });

  await logAudit(
    db,
    ctx,
    `Recorded ${quote.number} as ${decision}${parsed.data.decidedByName ? ` by ${parsed.data.decidedByName}` : ""}`,
    { type: "quote", id: quoteId },
  );
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${quoteId}`);
  revalidatePath("/deficiencies");
  return { ok: decision === "approved" ? "Approval recorded." : "Decline recorded." };
}

export async function setQuoteStatus(quoteId: string, status: "draft" | "cancelled"): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(quoteId)) return;
  const quote = await loadQuote(db, ctx.orgId, quoteId);
  if (!quote || !canTransitionQuote(quote.status, status)) return;

  await db
    .update(schema.quotes)
    .set({ status, ...(status === "draft" ? { sentAt: null, sentToEmail: "" } : {}) })
    .where(and(eq(schema.quotes.organizationId, ctx.orgId), eq(schema.quotes.id, quoteId)));
  await logAudit(db, ctx, `Moved quote ${quote.number} to ${status}`, { type: "quote", id: quoteId });
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${quoteId}`);
}

/**
 * Turns an approved quote into a job.
 *
 * A deliberate second click rather than something approval does by itself: the
 * decision and the commitment are different acts, and an approval recorded
 * against the wrong quote should be correctable without a stray job appearing
 * in the dispatch backlog. `raised_work_order_id` is what stops it happening
 * twice.
 */
export async function raiseWorkOrderFromQuote(quoteId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(quoteId)) return;

  const quote = await loadQuote(db, ctx.orgId, quoteId);
  if (!quote || quote.status !== "approved" || quote.raisedWorkOrderId) return;

  const lines = await db
    .select({ quantity: schema.quoteLines.quantity, unitPriceCents: schema.quoteLines.unitPriceCents })
    .from(schema.quoteLines)
    .where(and(eq(schema.quoteLines.organizationId, ctx.orgId), eq(schema.quoteLines.quoteId, quoteId)));
  // What the customer agreed to pay becomes the job's not-to-exceed, so the
  // technician cannot quietly run past the number somebody signed off.
  const nteCents = lines.reduce((total, l) => total + Math.round(l.quantity * l.unitPriceCents), 0) || null;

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
        customerId: quote.customerId,
        locationId: quote.locationId,
        assetId: quote.assetId,
        title: quote.title,
        reportedProblem: quote.summary,
        priority: "standard",
        status: "new",
        source: "quote",
        nteCents,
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
      .update(schema.quotes)
      .set({ raisedWorkOrderId: workOrder.id })
      .where(and(eq(schema.quotes.organizationId, ctx.orgId), eq(schema.quotes.id, quoteId)));

    if (quote.deficiencyId) {
      const [deficiency] = await tx
        .select({ status: schema.deficiencies.status })
        .from(schema.deficiencies)
        .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, quote.deficiencyId)))
        .limit(1);
      if (deficiency && canTransitionDeficiency(deficiency.status, "scheduled")) {
        await tx
          .update(schema.deficiencies)
          .set({ status: "scheduled", resolvedWorkOrderId: workOrder.id })
          .where(and(eq(schema.deficiencies.organizationId, ctx.orgId), eq(schema.deficiencies.id, quote.deficiencyId)));
      }
    }

    return workOrder;
  });

  await logAudit(db, ctx, `Raised ${created.number} from quote ${quote.number}`, { type: "quote", id: quoteId });
  revalidatePath(PATH);
  revalidatePath("/work-orders");
  revalidatePath("/dispatch");
  revalidatePath("/deficiencies");
  redirect(`/work-orders/${created.id}`);
}
