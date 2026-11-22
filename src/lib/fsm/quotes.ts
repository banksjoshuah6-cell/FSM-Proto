import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { LineKind, QuoteStatus } from "@/db/schema";
import { quoteTotals } from "@/lib/domain/quotes";

// Reading quotes. Writing them lives in src/app/(app)/quotes/actions.ts.
//
// Every function takes orgId and every query filters on it. The composite
// foreign keys mean a quote cannot point at another company's customer in the
// first place, but that constrains what can be written, not what is read back:
// a query that forgot its organization would still happily return somebody
// else's quotes.

const { quotes, quoteLines, customers, locations, assets, deficiencies, workOrders } = schema;

export interface QuoteListRow {
  id: string;
  number: string;
  title: string;
  status: QuoteStatus;
  customerName: string | null;
  validUntil: string | null;
  sentAt: Date | null;
  decidedAt: Date | null;
  totalCents: number;
  raisedWorkOrderId: string | null;
}

export async function listQuotes(db: Db, orgId: string): Promise<QuoteListRow[]> {
  const rows = await db
    .select({
      id: quotes.id,
      number: quotes.number,
      title: quotes.title,
      status: quotes.status,
      customerName: customers.name,
      validUntil: quotes.validUntil,
      sentAt: quotes.sentAt,
      decidedAt: quotes.decidedAt,
      raisedWorkOrderId: quotes.raisedWorkOrderId,
      createdAt: quotes.createdAt,
    })
    .from(quotes)
    .leftJoin(customers, eq(customers.id, quotes.customerId))
    .where(eq(quotes.organizationId, orgId))
    .orderBy(desc(quotes.createdAt));

  // One query for every line in the organization's quotes, summed in memory
  // rather than a correlated subquery per row: the list is small, and this
  // keeps the total identical to the one the document page shows, because both
  // go through quoteTotals.
  const lines = await db
    .select({ quoteId: quoteLines.quoteId, quantity: quoteLines.quantity, unitPriceCents: quoteLines.unitPriceCents })
    .from(quoteLines)
    .where(eq(quoteLines.organizationId, orgId));

  const byQuote = new Map<string, { quantity: number; unitPriceCents: number }[]>();
  for (const line of lines) {
    const list = byQuote.get(line.quoteId);
    if (list) list.push(line);
    else byQuote.set(line.quoteId, [line]);
  }

  return rows.map((row) => ({
    ...row,
    totalCents: quoteTotals(byQuote.get(row.id) ?? []).subtotalCents,
  }));
}

export interface QuoteLineRow {
  id: string;
  position: number;
  kind: LineKind;
  description: string;
  quantity: number;
  unitPriceCents: number;
  priceBookItemId: string | null;
}

export interface QuoteDetail {
  id: string;
  number: string;
  title: string;
  summary: string;
  status: QuoteStatus;
  validUntil: string | null;
  sentAt: Date | null;
  sentToEmail: string;
  decidedAt: Date | null;
  decidedByName: string;
  decisionNote: string;
  raisedWorkOrderId: string | null;
  raisedWorkOrderNumber: string | null;
  customerId: string | null;
  customerName: string | null;
  customerEmail: string | null;
  locationId: string | null;
  locationName: string | null;
  assetId: string | null;
  assetName: string | null;
  deficiencyId: string | null;
  deficiencyTitle: string | null;
  lines: QuoteLineRow[];
}

export async function getQuote(db: Db, orgId: string, quoteId: string): Promise<QuoteDetail | null> {
  const [row] = await db
    .select({
      id: quotes.id,
      number: quotes.number,
      title: quotes.title,
      summary: quotes.summary,
      status: quotes.status,
      validUntil: quotes.validUntil,
      sentAt: quotes.sentAt,
      sentToEmail: quotes.sentToEmail,
      decidedAt: quotes.decidedAt,
      decidedByName: quotes.decidedByName,
      decisionNote: quotes.decisionNote,
      raisedWorkOrderId: quotes.raisedWorkOrderId,
      raisedWorkOrderNumber: workOrders.number,
      customerId: quotes.customerId,
      customerName: customers.name,
      customerEmail: customers.billingEmail,
      locationId: quotes.locationId,
      locationName: locations.name,
      assetId: quotes.assetId,
      assetName: assets.name,
      deficiencyId: quotes.deficiencyId,
      deficiencyTitle: deficiencies.title,
    })
    .from(quotes)
    .leftJoin(customers, eq(customers.id, quotes.customerId))
    .leftJoin(locations, eq(locations.id, quotes.locationId))
    .leftJoin(assets, eq(assets.id, quotes.assetId))
    .leftJoin(deficiencies, eq(deficiencies.id, quotes.deficiencyId))
    .leftJoin(workOrders, eq(workOrders.id, quotes.raisedWorkOrderId))
    .where(and(eq(quotes.organizationId, orgId), eq(quotes.id, quoteId)))
    .limit(1);
  if (!row) return null;

  const lines = await db
    .select({
      id: quoteLines.id,
      position: quoteLines.position,
      kind: quoteLines.kind,
      description: quoteLines.description,
      quantity: quoteLines.quantity,
      unitPriceCents: quoteLines.unitPriceCents,
      priceBookItemId: quoteLines.priceBookItemId,
    })
    .from(quoteLines)
    .where(and(eq(quoteLines.organizationId, orgId), eq(quoteLines.quoteId, quoteId)))
    .orderBy(asc(quoteLines.position), asc(quoteLines.createdAt));

  return { ...row, lines };
}

export interface QuoteLink {
  id: string;
  number: string;
  status: QuoteStatus;
}

/**
 * The latest quote against each write-up, keyed by deficiency.
 *
 * One query for the whole queue rather than one per row: the triage page shows
 * every open deficiency, and asking per card would be a query per finding.
 */
export async function quoteLinksByDeficiency(db: Db, orgId: string): Promise<Map<string, QuoteLink>> {
  const rows = await db
    .select({ id: quotes.id, number: quotes.number, status: quotes.status, deficiencyId: quotes.deficiencyId })
    .from(quotes)
    .where(eq(quotes.organizationId, orgId))
    .orderBy(asc(quotes.createdAt));

  const byDeficiency = new Map<string, QuoteLink>();
  // Ascending, so a later quote against the same finding replaces the earlier
  // one: re-quoting after a decline is normal, and the newest is the live one.
  for (const row of rows) {
    if (row.deficiencyId) byDeficiency.set(row.deficiencyId, { id: row.id, number: row.number, status: row.status });
  }
  return byDeficiency;
}
