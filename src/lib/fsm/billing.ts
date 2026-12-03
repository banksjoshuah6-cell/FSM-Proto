import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { LineKind } from "@/db/schema";
import { matchPriceBook } from "@/lib/domain/pricebook";
import { formatSalesOrderNumber, priceParts, priceTime, type RateContext } from "@/lib/domain/pricing";
import { rollupVisitTime } from "@/lib/domain/time-entries";

// Turning recorded work into something chargeable.
//
// Lines are materialised rows rather than a view, because the office has to be
// able to correct a price before charging. The cost of that is keeping them in
// step with the underlying records, which is what `sourceType`/`sourceId` and
// the `overridden` flag are for: regenerating updates the lines it created and
// leaves alone the ones a person has touched.

const { salesOrders, salesOrderLines, visits, visitParts, timeEntries, workOrders, customers, priceBookItems } = schema;

/** The rates in force for this customer, read once per regeneration. */
async function rateContext(db: Db, orgId: string, customerId: string | null): Promise<RateContext> {
  const [customer] = customerId
    ? await db
        .select({ rate: customers.defaultLaborRateCents })
        .from(customers)
        .where(and(eq(customers.organizationId, orgId), eq(customers.id, customerId)))
        .limit(1)
    : [];

  const book = await db
    .select()
    .from(priceBookItems)
    .where(eq(priceBookItems.organizationId, orgId));

  // The price book holds ranges; an hourly rate and a trip charge are its
  // labour and travel entries at the midpoint.
  const labor = book.find((b) => b.kind === "labor" && b.unit === "hour");
  const trip = book.find((b) => b.kind === "travel" && b.unit === "trip");

  return {
    customerLaborRateCents: customer?.rate ?? null,
    priceBookLaborRateCents: labor ? Math.round((labor.lowCents + labor.highCents) / 2) : null,
    tripChargeCents: trip ? Math.round((trip.lowCents + trip.highCents) / 2) : null,
  };
}

/** The work order's open sales order, created with a number if there isn't one. */
async function openSalesOrder(db: Db, orgId: string, workOrderId: string) {
  const findOpen = (tx: Db) =>
    tx
      .select()
      .from(salesOrders)
      .where(
        and(
          eq(salesOrders.organizationId, orgId),
          eq(salesOrders.workOrderId, workOrderId),
          inArray(salesOrders.status, ["draft", "ready"]),
        ),
      )
      .orderBy(asc(salesOrders.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null);

  const existing = await findOpen(db);
  if (existing) return existing;

  // Check-then-create, so the check and the create have to be one unit: two
  // syncs finishing at the same moment would otherwise each open an order and
  // leave half the lines on one nobody looks at. Locking the work order row
  // makes the second one wait and then find the first one's order.
  return db.transaction(async (tx) => {
    const [workOrder] = await tx
      .select({ customerId: workOrders.customerId, poNumber: workOrders.poNumber })
      .from(workOrders)
      .where(and(eq(workOrders.organizationId, orgId), eq(workOrders.id, workOrderId)))
      .for("update")
      .limit(1);
    if (!workOrder) return null;

    const raced = await findOpen(tx);
    if (raced) return raced;

    // Same atomic counter trick as work order numbers.
    const [org] = await tx
      .update(schema.organizations)
      .set({ salesOrderSeq: sql`${schema.organizations.salesOrderSeq} + 1` })
      .where(eq(schema.organizations.id, orgId))
      .returning({ seq: schema.organizations.salesOrderSeq });

    const [created] = await tx
      .insert(salesOrders)
      .values({
        organizationId: orgId,
        number: formatSalesOrderNumber(org.seq),
        workOrderId,
        customerId: workOrder.customerId,
        poNumber: workOrder.poNumber,
        status: "draft",
      })
      .returning();
    return created;
  });
}

/**
 * Sources (part or visit time) already charged on an invoiced order for this
 * work order. Those must never be billed a second time on a later order.
 */
async function invoicedSources(db: Db, orgId: string, workOrderId: string): Promise<Set<string>> {
  const rows = await db
    .select({ sourceType: salesOrderLines.sourceType, sourceId: salesOrderLines.sourceId, kind: salesOrderLines.kind })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId))
    .where(
      and(
        eq(salesOrderLines.organizationId, orgId),
        eq(salesOrders.workOrderId, workOrderId),
        eq(salesOrders.status, "invoiced"),
      ),
    );
  return new Set(rows.filter((r) => r.sourceId).map((r) => `${r.sourceType}:${r.sourceId}:${r.kind}`));
}

interface DraftRow {
  visitId: string;
  kind: LineKind;
  description: string;
  quantity: number;
  unitPriceCents: number;
  priceBookItemId: string | null;
  sourceType: "part" | "time";
  sourceId: string;
}

/**
 * Rebuilds the chargeable lines for a work order from its visits.
 *
 * Safe to call as often as you like: it is keyed on the underlying part and
 * time rows, so finishing a second visit adds that visit's lines rather than
 * duplicating the first visit's.
 *
 * `db` is usually a transaction, not the pool. Every caller but one is an
 * applier in the field sync route, which receives a savepoint and happens to
 * name its parameter `db` — so the reads below run on one connection, and they
 * are written one at a time for that reason. See the note on the first of them.
 */
export async function refreshSalesOrder(db: Db, orgId: string, workOrderId: string): Promise<string | null> {
  const order = await openSalesOrder(db, orgId, workOrderId);
  // A sales order already sent for charging is left exactly as it was.
  if (!order || order.status !== "draft") return order?.id ?? null;

  const rates = await rateContext(db, orgId, order.customerId);

  // One at a time rather than Promise.all, and not as a style preference.
  //
  // On a transaction `db` is a single connection, and several queries issued
  // at once on one connection is not concurrency: node-postgres puts them in a
  // queue and runs them one after another regardless. The fan-out bought
  // nothing, and pg deprecated it — "Calling client.query() when the client is
  // already executing a query is deprecated and will be removed in pg@9.0" —
  // which is the warning in the production log. In pg 9 the queue goes away, so
  // this would have stopped being a warning and started being a lost query.
  const visitRows = await db
    .select({ id: visits.id, seq: visits.seq })
    .from(visits)
    .where(and(eq(visits.organizationId, orgId), eq(visits.workOrderId, workOrderId)))
    .orderBy(asc(visits.seq));
  const book = await db.select().from(priceBookItems).where(eq(priceBookItems.organizationId, orgId));
  // The equipment's category narrows price book matching, the same way the
  // quote audit uses it.
  const category = await db
    .select({ category: schema.assets.category })
    .from(workOrders)
    .leftJoin(schema.assets, eq(schema.assets.id, workOrders.assetId))
    .where(and(eq(workOrders.organizationId, orgId), eq(workOrders.id, workOrderId)))
    .limit(1)
    .then((rows) => rows[0]?.category ?? "");
  const visitIds = visitRows.map((v) => v.id);
  if (visitIds.length === 0) return order.id;

  const parts = await db
    .select()
    .from(visitParts)
    .where(and(eq(visitParts.organizationId, orgId), inArray(visitParts.visitId, visitIds)));
  const entries = await db
    .select()
    .from(timeEntries)
    .where(and(eq(timeEntries.organizationId, orgId), inArray(timeEntries.visitId, visitIds)));

  const drafts: DraftRow[] = [];

  for (const part of parts) {
    // An off-book part still gets a line, at zero, so the office notices it
    // rather than it quietly going unbilled.
    const match = part.priceBookItemId
      ? (book.find((b) => b.id === part.priceBookItemId) ?? null)
      : matchPriceBook({ description: part.description, kind: part.kind }, category, book);
    const priced = priceParts(
      {
        description: part.description,
        quantity: part.quantity,
        kind: part.kind,
        priceBookItemId: part.priceBookItemId,
        unitPriceCents: part.unitPriceCents,
      },
      match ? { id: match.id, name: match.name, kind: match.kind, unit: match.unit, lowCents: match.lowCents, highCents: match.highCents } : null,
    );
    drafts.push({
      visitId: part.visitId,
      kind: priced.kind,
      description: priced.description,
      quantity: priced.quantity,
      unitPriceCents: priced.unitPriceCents,
      priceBookItemId: priced.priceBookItemId,
      sourceType: "part",
      sourceId: part.id,
    });
  }

  for (const visit of visitRows) {
    const mine = entries
      .filter((e) => e.visitId === visit.id)
      .map((e) => ({
        kind: e.kind,
        startedAt: e.startedAt,
        endedAt: e.endedAt,
        minutes: e.minutes,
        billable: e.billable,
      }));
    if (mine.length === 0) continue;
    const totals = rollupVisitTime(mine);
    for (const line of priceTime({ laborMinutes: totals.laborMinutes, travelMinutes: totals.travelMinutes }, rates)) {
      drafts.push({
        visitId: visit.id,
        kind: line.kind,
        description: visitRows.length > 1 ? `${line.description} (visit ${visit.seq})` : line.description,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        priceBookItemId: line.priceBookItemId,
        sourceType: "time",
        sourceId: visit.id,
      });
    }
  }

  const existing = await db
    .select()
    .from(salesOrderLines)
    .where(and(eq(salesOrderLines.organizationId, orgId), eq(salesOrderLines.salesOrderId, order.id)));
  const alreadyInvoiced = await invoicedSources(db, orgId, workOrderId);

  let position = 0;
  for (const draft of drafts) {
    if (alreadyInvoiced.has(`${draft.sourceType}:${draft.sourceId}:${draft.kind}`)) continue;
    const match = existing.find(
      (l) => l.sourceType === draft.sourceType && l.sourceId === draft.sourceId && l.kind === draft.kind,
    );
    if (match) {
      // Never undo a decision a person made about price or quantity.
      if (!match.overridden) {
        await db
          .update(salesOrderLines)
          .set({
            description: draft.description,
            quantity: draft.quantity,
            unitPriceCents: draft.unitPriceCents,
            priceBookItemId: draft.priceBookItemId,
            position: position,
          })
          .where(and(eq(salesOrderLines.organizationId, orgId), eq(salesOrderLines.id, match.id)));
      }
    } else {
      await db
        .insert(salesOrderLines)
        .values({
          organizationId: orgId,
          salesOrderId: order.id,
          visitId: draft.visitId,
          position,
          kind: draft.kind,
          description: draft.description,
          quantity: draft.quantity,
          unitPriceCents: draft.unitPriceCents,
          priceBookItemId: draft.priceBookItemId,
          sourceType: draft.sourceType,
          sourceId: draft.sourceId,
        })
        .onConflictDoNothing();
    }
    position++;
  }

  // A part or time entry that was deleted takes its generated line with it,
  // unless somebody has edited that line, in which case it is their business.
  const wanted = new Set(
    drafts.map((d) => `${d.sourceType}:${d.sourceId}:${d.kind}`).filter((key) => !alreadyInvoiced.has(key)),
  );
  for (const line of existing) {
    if (line.sourceType === "manual" || line.overridden) continue;
    if (!wanted.has(`${line.sourceType}:${line.sourceId}:${line.kind}`)) {
      await db.delete(salesOrderLines).where(and(eq(salesOrderLines.organizationId, orgId), eq(salesOrderLines.id, line.id)));
    }
  }

  return order.id;
}
