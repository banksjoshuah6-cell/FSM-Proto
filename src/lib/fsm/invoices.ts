import "server-only";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { InvoiceStatus, InvoiceTerms, LineKind } from "@/db/schema";

// Reading invoices. Writing them lives in src/app/(app)/invoices/actions.ts.
//
// An invoice holds no lines of its own: it points at the sales orders it
// covers, and those hold the lines. Everything here therefore joins through
// sales_orders, and every query filters on the organization.

const { invoices, salesOrders, salesOrderLines, workOrders, customers, users } = schema;

export interface InvoiceListRow {
  id: string;
  number: string;
  customerName: string;
  status: InvoiceStatus;
  terms: InvoiceTerms;
  issuedOn: string | null;
  dueOn: string | null;
  paidAt: Date | null;
  totalCents: number;
  jobCount: number;
}

export async function listInvoices(db: Db, orgId: string): Promise<InvoiceListRow[]> {
  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      customerName: invoices.customerName,
      status: invoices.status,
      terms: invoices.terms,
      issuedOn: invoices.issuedOn,
      dueOn: invoices.dueOn,
      paidAt: invoices.paidAt,
      createdAt: invoices.createdAt,
    })
    .from(invoices)
    .where(eq(invoices.organizationId, orgId))
    .orderBy(desc(invoices.createdAt));

  // One pass for every line on every invoiced job, totalled in memory. The
  // alternative is a correlated subquery per invoice; the list is small and
  // this keeps the figure identical to the one the document shows.
  const lines = await db
    .select({
      invoiceId: salesOrders.invoiceId,
      salesOrderId: salesOrderLines.salesOrderId,
      quantity: salesOrderLines.quantity,
      unitPriceCents: salesOrderLines.unitPriceCents,
    })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId))
    .where(and(eq(salesOrderLines.organizationId, orgId), sql`${salesOrders.invoiceId} is not null`));

  const totals = new Map<string, { cents: number; jobs: Set<string> }>();
  for (const line of lines) {
    const key = line.invoiceId as string;
    const entry = totals.get(key) ?? { cents: 0, jobs: new Set<string>() };
    entry.cents += Math.round(line.quantity * line.unitPriceCents);
    entry.jobs.add(line.salesOrderId);
    totals.set(key, entry);
  }

  // Jobs with no lines still count as covered, so take the job count from the
  // sales orders rather than from the lines.
  const covered = await db
    .select({ invoiceId: salesOrders.invoiceId, id: salesOrders.id })
    .from(salesOrders)
    .where(and(eq(salesOrders.organizationId, orgId), sql`${salesOrders.invoiceId} is not null`));
  const jobCounts = new Map<string, number>();
  for (const row of covered) {
    jobCounts.set(row.invoiceId as string, (jobCounts.get(row.invoiceId as string) ?? 0) + 1);
  }

  return rows.map((row) => ({
    ...row,
    totalCents: totals.get(row.id)?.cents ?? 0,
    jobCount: jobCounts.get(row.id) ?? 0,
  }));
}

export interface InvoiceJobDetail {
  salesOrderId: string;
  salesOrderNumber: string;
  workOrderId: string;
  workOrderNumber: string;
  workOrderTitle: string;
  lines: { id: string; kind: LineKind; description: string; quantity: number; unitPriceCents: number }[];
}

export interface InvoiceDetail {
  id: string;
  number: string;
  customerId: string | null;
  customerName: string;
  customerEmail: string | null;
  status: InvoiceStatus;
  terms: InvoiceTerms;
  issuedOn: string | null;
  dueOn: string | null;
  sentAt: Date | null;
  sentToEmail: string;
  paidAt: Date | null;
  paymentReference: string;
  notes: string;
  raisedByName: string | null;
  jobs: InvoiceJobDetail[];
}

export async function getInvoice(db: Db, orgId: string, invoiceId: string): Promise<InvoiceDetail | null> {
  const [invoice] = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      customerId: invoices.customerId,
      customerName: invoices.customerName,
      customerEmail: customers.billingEmail,
      status: invoices.status,
      terms: invoices.terms,
      issuedOn: invoices.issuedOn,
      dueOn: invoices.dueOn,
      sentAt: invoices.sentAt,
      sentToEmail: invoices.sentToEmail,
      paidAt: invoices.paidAt,
      paymentReference: invoices.paymentReference,
      notes: invoices.notes,
      raisedByName: users.name,
    })
    .from(invoices)
    .leftJoin(customers, eq(customers.id, invoices.customerId))
    .leftJoin(users, eq(users.id, invoices.createdByUserId))
    .where(and(eq(invoices.organizationId, orgId), eq(invoices.id, invoiceId)))
    .limit(1);
  if (!invoice) return null;

  const jobs = await db
    .select({
      salesOrderId: salesOrders.id,
      salesOrderNumber: salesOrders.number,
      workOrderId: workOrders.id,
      workOrderNumber: workOrders.number,
      workOrderTitle: workOrders.title,
    })
    .from(salesOrders)
    .innerJoin(workOrders, eq(workOrders.id, salesOrders.workOrderId))
    .where(and(eq(salesOrders.organizationId, orgId), eq(salesOrders.invoiceId, invoiceId)))
    .orderBy(asc(salesOrders.number));

  const lines = await db
    .select({
      id: salesOrderLines.id,
      salesOrderId: salesOrderLines.salesOrderId,
      kind: salesOrderLines.kind,
      description: salesOrderLines.description,
      quantity: salesOrderLines.quantity,
      unitPriceCents: salesOrderLines.unitPriceCents,
    })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId))
    .where(and(eq(salesOrderLines.organizationId, orgId), eq(salesOrders.invoiceId, invoiceId)))
    .orderBy(asc(salesOrderLines.position));

  return {
    ...invoice,
    jobs: jobs.map((job) => ({
      ...job,
      lines: lines.filter((line) => line.salesOrderId === job.salesOrderId),
    })),
  };
}

export interface BillableJob {
  salesOrderId: string;
  salesOrderNumber: string;
  workOrderNumber: string;
  workOrderTitle: string;
  customerId: string;
  customerName: string;
  totalCents: number;
  lineCount: number;
}

/**
 * Finished work waiting to be billed.
 *
 * Ready to charge, not already on an invoice, and belonging to a customer —
 * in-house work on your own estate has nobody to send a bill to.
 */
export async function listBillableJobs(db: Db, orgId: string): Promise<BillableJob[]> {
  const rows = await db
    .select({
      salesOrderId: salesOrders.id,
      salesOrderNumber: salesOrders.number,
      workOrderNumber: workOrders.number,
      workOrderTitle: workOrders.title,
      customerId: salesOrders.customerId,
      customerName: customers.name,
    })
    .from(salesOrders)
    .innerJoin(workOrders, eq(workOrders.id, salesOrders.workOrderId))
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(
      and(
        eq(salesOrders.organizationId, orgId),
        eq(salesOrders.status, "ready"),
        isNull(salesOrders.invoiceId),
      ),
    )
    .orderBy(asc(customers.name), asc(salesOrders.number));

  const lines = await db
    .select({
      salesOrderId: salesOrderLines.salesOrderId,
      quantity: salesOrderLines.quantity,
      unitPriceCents: salesOrderLines.unitPriceCents,
    })
    .from(salesOrderLines)
    .where(eq(salesOrderLines.organizationId, orgId));

  return rows.map((row) => {
    const own = lines.filter((line) => line.salesOrderId === row.salesOrderId);
    return {
      ...row,
      customerId: row.customerId as string,
      totalCents: own.reduce((total, line) => total + Math.round(line.quantity * line.unitPriceCents), 0),
      lineCount: own.length,
    };
  });
}
