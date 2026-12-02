"use server";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { schema, type Db } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit, ownedId } from "@/lib/dal";
import { todayIso } from "@/lib/domain/dates";
import { canTransitionInvoice, dueDateFor, formatInvoiceNumber } from "@/lib/domain/invoices";
import { fields, isUuid, text } from "@/lib/validation";

const PATH = "/invoices";

async function loadInvoice(db: Db, orgId: string, invoiceId: string) {
  const [row] = await db
    .select({
      id: schema.invoices.id,
      number: schema.invoices.number,
      status: schema.invoices.status,
      terms: schema.invoices.terms,
      issuedOn: schema.invoices.issuedOn,
      customerName: schema.invoices.customerName,
    })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.organizationId, orgId), eq(schema.invoices.id, invoiceId)))
    .limit(1);
  return row ?? null;
}

const RaiseSchema = z.object({
  customerId: z.string().trim(),
  terms: z.enum(schema.invoiceTerms.enumValues),
  notes: text(2000),
});

/**
 * Raises an invoice for the jobs ticked on the form.
 *
 * Everything happens in one transaction: the number is allocated, the invoice
 * is written, and every job it covers is moved to "invoiced" and pointed at
 * it. That last step is what freezes them — an invoiced sales order cannot be
 * edited or rebuilt, so the document the customer receives cannot change
 * underneath them afterwards.
 *
 * The jobs are re-read inside the write with the same conditions the picker
 * used. A job that somebody else invoiced while this form was open simply is
 * not there any more, and billing it twice is the one mistake worth going out
 * of the way to prevent.
 */
export async function raiseInvoice(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = RaiseSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const i = parsed.data;

  const customerId = await ownedId(db, ctx.orgId, schema.customers, i.customerId);
  if (!customerId) return { error: "That customer doesn't exist.", values };
  const [customer] = await db
    .select({ name: schema.customers.name })
    .from(schema.customers)
    .where(and(eq(schema.customers.organizationId, ctx.orgId), eq(schema.customers.id, customerId)))
    .limit(1);

  const picked = formData.getAll("salesOrderIds").map(String).filter(isUuid);
  if (picked.length === 0) return { error: "Tick at least one job to bill.", values };

  const issuedOn = todayIso();
  const created = await db.transaction(async (tx) => {
    // Still billable, still this customer's, still unbilled.
    const jobs = await tx
      .select({ id: schema.salesOrders.id })
      .from(schema.salesOrders)
      .where(
        and(
          eq(schema.salesOrders.organizationId, ctx.orgId),
          eq(schema.salesOrders.customerId, customerId),
          eq(schema.salesOrders.status, "ready"),
          isNull(schema.salesOrders.invoiceId),
          inArray(schema.salesOrders.id, picked),
        ),
      );
    if (jobs.length === 0) return null;

    const [org] = await tx
      .update(schema.organizations)
      .set({ invoiceSeq: sql`${schema.organizations.invoiceSeq} + 1` })
      .where(eq(schema.organizations.id, ctx.orgId))
      .returning({ seq: schema.organizations.invoiceSeq });

    const [invoice] = await tx
      .insert(schema.invoices)
      .values({
        organizationId: ctx.orgId,
        number: formatInvoiceNumber(org.seq),
        customerId,
        customerName: customer?.name ?? "Unknown customer",
        status: "draft",
        terms: i.terms,
        issuedOn,
        dueOn: dueDateFor(issuedOn, i.terms),
        notes: i.notes,
        createdByUserId: ctx.userId,
      })
      .returning({ id: schema.invoices.id, number: schema.invoices.number });

    await tx
      .update(schema.salesOrders)
      .set({ status: "invoiced", invoiceId: invoice.id })
      .where(
        and(
          eq(schema.salesOrders.organizationId, ctx.orgId),
          inArray(
            schema.salesOrders.id,
            jobs.map((job) => job.id),
          ),
        ),
      );

    return { ...invoice, jobCount: jobs.length };
  });

  if (!created) return { error: "Those jobs are no longer waiting to be billed.", values };

  await logAudit(db, ctx, `Raised ${created.number} for ${customer?.name ?? "a customer"} covering ${created.jobCount} job(s)`, {
    type: "invoice",
    id: created.id,
  });
  revalidatePath(PATH);
  revalidatePath("/sales-orders");
  redirect(`${PATH}/${created.id}`);
}

const SentSchema = z.object({ sentToEmail: z.string().trim().max(200).optional().transform((v) => v ?? "") });

/**
 * Records that the invoice has gone out.
 *
 * The app does not send it. The office pastes the prepared text into their own
 * mail client, from their own address, so a query about the bill arrives
 * somewhere a person reads.
 */
export async function markInvoiceSent(invoiceId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(invoiceId)) return { error: "That invoice doesn't exist." };
  const parsed = SentSchema.safeParse(fields(formData));
  if (!parsed.success) return { error: "That email address doesn't look right." };

  const invoice = await loadInvoice(db, ctx.orgId, invoiceId);
  if (!invoice) return { error: "That invoice doesn't exist." };
  if (!canTransitionInvoice(invoice.status, "sent")) return { error: "This invoice can't be sent from here." };

  await db
    .update(schema.invoices)
    .set({ status: "sent", sentAt: new Date(), sentToEmail: parsed.data.sentToEmail })
    .where(and(eq(schema.invoices.organizationId, ctx.orgId), eq(schema.invoices.id, invoiceId)));

  await logAudit(db, ctx, `Sent ${invoice.number}${parsed.data.sentToEmail ? ` to ${parsed.data.sentToEmail}` : ""}`, {
    type: "invoice",
    id: invoiceId,
  });
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${invoiceId}`);
  return { ok: "Marked as sent." };
}

const PaidSchema = z.object({ paymentReference: text(120) });

/** Records the money arriving. */
export async function markInvoicePaid(invoiceId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(invoiceId)) return { error: "That invoice doesn't exist." };
  const parsed = PaidSchema.safeParse(fields(formData));
  if (!parsed.success) return invalid(parsed.error, fields(formData));

  const invoice = await loadInvoice(db, ctx.orgId, invoiceId);
  if (!invoice) return { error: "That invoice doesn't exist." };
  if (!canTransitionInvoice(invoice.status, "paid")) {
    return { error: "Only an invoice that has been sent can be marked paid." };
  }

  await db
    .update(schema.invoices)
    .set({ status: "paid", paidAt: new Date(), paymentReference: parsed.data.paymentReference })
    .where(and(eq(schema.invoices.organizationId, ctx.orgId), eq(schema.invoices.id, invoiceId)));

  await logAudit(db, ctx, `${invoice.number} paid${parsed.data.paymentReference ? ` (${parsed.data.paymentReference})` : ""}`, {
    type: "invoice",
    id: invoiceId,
  });
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${invoiceId}`);
  return { ok: "Payment recorded." };
}

/**
 * Withdraws an invoice, or pulls it back to draft.
 *
 * Voiding releases the jobs it covered: they go back to "ready" with no
 * invoice, so they can be billed properly on another one. The invoice itself
 * stays, number and all — a number that has been in front of a customer is
 * part of the books even when it was a mistake, and a gap in the sequence is
 * exactly what an accountant asks about.
 */
export async function setInvoiceStatus(invoiceId: string, status: "draft" | "void"): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(invoiceId)) return;
  if (status !== "draft" && status !== "void") return;
  const invoice = await loadInvoice(db, ctx.orgId, invoiceId);
  if (!invoice || !canTransitionInvoice(invoice.status, status)) return;

  await db.transaction(async (tx) => {
    await tx
      .update(schema.invoices)
      .set({ status, ...(status === "draft" ? { sentAt: null, sentToEmail: "" } : {}) })
      .where(and(eq(schema.invoices.organizationId, ctx.orgId), eq(schema.invoices.id, invoiceId)));

    if (status === "void") {
      await tx
        .update(schema.salesOrders)
        .set({ status: "ready", invoiceId: null })
        .where(and(eq(schema.salesOrders.organizationId, ctx.orgId), eq(schema.salesOrders.invoiceId, invoiceId)));
    }
  });

  await logAudit(db, ctx, `Moved ${invoice.number} to ${status}`, { type: "invoice", id: invoiceId });
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${invoiceId}`);
  revalidatePath("/sales-orders");
}
