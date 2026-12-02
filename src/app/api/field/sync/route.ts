import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import type { VisitStatus } from "@/db/schema";
import { getCurrentUser, type Ctx } from "@/lib/dal";
import { normalizeCategory } from "@/lib/domain/categories";
import { hasSurface } from "@/lib/domain/roles";
import {
  MUTATION_SCHEMAS,
  SyncRequest,
  type Mutation,
  type MutationResult,
  type MutationType,
} from "@/lib/domain/field-mutations";
import { canTransition, isTerminal as isTerminalStatus, stampFor } from "@/lib/domain/visits";
import { TECHNICIAN_COMMENT_VISIBILITY } from "@/lib/domain/timeline";
import { refreshSalesOrder } from "@/lib/fsm/billing";
import { stockedItem, vanForTechnician } from "@/lib/fsm/inventory";
import { refreshWorkOrderStatus } from "@/lib/fsm/work-orders";

// Everything a technician records arrives here.
//
// A Route Handler rather than a Server Action, on purpose. Server Actions are
// addressed by a build-specific id that rotates, so a mutation queued on a
// phone running a two-week-old cached build would have nowhere to go; a
// versioned URL survives deploys. Actions also cannot be called from a service
// worker, which is where the offline queue will drain from.
//
// The rule that makes retrying safe: a well-formed batch always returns 200,
// and per-item business outcomes live in `results`. A non-200 means "the server
// never saw this, send the whole batch again". If a validation failure came
// back as 400 the client could not tell a transient problem from one that will
// never succeed, and would either lose work or retry forever.

export const dynamic = "force-dynamic";

interface FieldCaller {
  ctx: Ctx;
  technicianId: string;
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Authenticates the caller. Returns JSON, never a redirect: this is an API, and
 * a 307 to the sign-in page would be parsed as a successful sync by a client
 * that only checks `res.ok`.
 */
async function authenticate(db: Db): Promise<FieldCaller | Response> {
  const ctx = await getCurrentUser();
  if (!ctx || !hasSurface(ctx.role, "field")) {
    return json({ code: "AUTH", message: "Sign in again to finish uploading." }, 401);
  }
  const [technician] = await db
    .select({ id: schema.technicians.id })
    .from(schema.technicians)
    .where(
      and(
        eq(schema.technicians.organizationId, ctx.orgId),
        eq(schema.technicians.userId, ctx.userId),
        eq(schema.technicians.active, true),
      ),
    )
    .limit(1);
  if (!technician) {
    return json({ code: "FORBIDDEN", message: "You don't have a technician profile." }, 403);
  }
  return { ctx, technicianId: technician.id };
}

class Rejected extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Applied {
  entityId?: string;
  warning?: string;
}

type VisitRow = typeof schema.visits.$inferSelect;

/** The visit, if it exists in the caller's company. Ownership is checked separately. */
async function findVisit(db: Db, caller: FieldCaller, visitId: string): Promise<VisitRow | null> {
  const [visit] = await db
    .select()
    .from(schema.visits)
    .where(and(eq(schema.visits.organizationId, caller.ctx.orgId), eq(schema.visits.id, visitId)))
    .limit(1);
  return visit ?? null;
}

async function assertOwnership(db: Db, caller: FieldCaller, visit: VisitRow): Promise<void> {
  // Being in the same company is not enough: a technician may only write to a
  // job that is theirs. The one exception is a job that *was* theirs and was
  // moved while they were offline — their record of the work they did is still
  // true and is still accepted. "Was theirs" is evidenced by anything they
  // already recorded against it; a job they were never on has no such trace.
  if (visit.technicianId !== caller.technicianId) {
    const visitId = visit.id;
    const [prior] = await db
      .select({ id: schema.syncMutations.id })
      .from(schema.syncMutations)
      .where(
        and(
          eq(schema.syncMutations.organizationId, caller.ctx.orgId),
          eq(schema.syncMutations.visitId, visitId),
          eq(schema.syncMutations.userId, caller.ctx.userId),
          eq(schema.syncMutations.status, "applied"),
        ),
      )
      .limit(1);
    if (!prior) throw new Rejected("FORBIDDEN", "That job is assigned to someone else.");
  }
}

/**
 * Dispatch may have moved the job to someone else while the technician was
 * offline. Their record of what happened is still true and is still accepted —
 * it is stamped with whoever actually did the work, and the assignment is left
 * as dispatch set it.
 */
function reassignmentWarning(visit: VisitRow, technicianId: string): string | undefined {
  if (visit.technicianId && visit.technicianId !== technicianId) {
    return "Dispatch moved this job to someone else. What you recorded was still saved.";
  }
  return undefined;
}

const APPLIERS: {
  [K in MutationType]: (
    db: Db,
    caller: FieldCaller,
    visit: VisitRow,
    payload: ReturnType<(typeof MUTATION_SCHEMAS)[K]["parse"]>,
  ) => Promise<Applied>;
} = {
  "visit.status": async (db, caller, visit, payload) => {
    const to = payload.to as VisitStatus;
    if (visit.status === to) return {}; // Already there: a duplicate, not an error.

    // A cancelled job keeps its cancellation, but the work still happened and
    // is still recorded. Somebody in the office has to decide what to bill.
    if (visit.status === "cancelled") {
      await db
        .update(schema.workOrders)
        .set({ needsReview: true })
        .where(and(eq(schema.workOrders.organizationId, caller.ctx.orgId), eq(schema.workOrders.id, visit.workOrderId)));
      return { warning: "This job was cancelled by dispatch. What you recorded was sent to the office." };
    }

    if (!canTransition(visit.status, to, "technician")) {
      throw new Rejected(
        isTerminalStatus(visit.status) ? "VISIT_CLOSED" : "TRANSITION_ILLEGAL",
        visit.status === "completed"
          ? "Dispatch has already closed this job."
          : `This job can't go from ${visit.status.replace("_", " ")} to ${to.replace("_", " ")}.`,
      );
    }

    const stamp = stampFor(to);
    await db
      .update(schema.visits)
      .set({
        status: to,
        ...(stamp ? { [stamp]: new Date(payload.at) } : {}),
        lockVersion: sql`${schema.visits.lockVersion} + 1`,
      })
      .where(and(eq(schema.visits.organizationId, caller.ctx.orgId), eq(schema.visits.id, visit.id)));
    await refreshWorkOrderStatus(db, caller.ctx.orgId, visit.workOrderId);
    if (to === "completed") await refreshSalesOrder(db, caller.ctx.orgId, visit.workOrderId);
    return { entityId: visit.id, warning: reassignmentWarning(visit, caller.technicianId) };
  },

  "visit.work": async (db, caller, visit, payload) => {
    await db
      .update(schema.visits)
      .set({
        ...(payload.workPerformed !== undefined ? { workPerformed: payload.workPerformed } : {}),
        ...(payload.recommendations !== undefined ? { recommendations: payload.recommendations } : {}),
        ...(payload.outcome !== undefined ? { outcome: payload.outcome } : {}),
        lockVersion: sql`${schema.visits.lockVersion} + 1`,
      })
      .where(and(eq(schema.visits.organizationId, caller.ctx.orgId), eq(schema.visits.id, visit.id)));
    if (payload.outcome !== undefined) await refreshWorkOrderStatus(db, caller.ctx.orgId, visit.workOrderId);
    return { entityId: visit.id };
  },

  "time.start": async (db, caller, visit, payload) => {
    // At most one clock runs per visit per technician: starting travel stops
    // work, and the other way round. Enforced here as well as in the app,
    // because the app may be an old cached build. Scoped to this technician —
    // two people on one job each keep their own clock.
    await closeRunningClocks(db, caller, visit.id, new Date(payload.startedAt));
    const [row] = await db
      .insert(schema.timeEntries)
      .values({
        organizationId: caller.ctx.orgId,
        visitId: visit.id,
        technicianId: caller.technicianId,
        kind: payload.kind,
        startedAt: new Date(payload.startedAt),
        billable: payload.kind !== "break",
        clientId: payload.clientId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.timeEntries.id });
    return { entityId: row?.id };
  },

  "time.stop": async (db, caller, visit, payload) => stopClock(db, caller, visit, payload, true),
  "time.manual": async (db, caller, visit, payload) => stopClock(db, caller, visit, payload, false),

  "part.add": async (db, caller, visit, payload) => {
    // The price book reference is checked against this company's book, not
    // trusted. A made-up id would otherwise fail the foreign key as a 500, and
    // another company's id would silently price a part off their book.
    let priceBookItemId: string | null = null;
    if (payload.priceBookItemId) {
      const [item] = await db
        .select({ id: schema.priceBookItems.id })
        .from(schema.priceBookItems)
        .where(and(eq(schema.priceBookItems.organizationId, caller.ctx.orgId), eq(schema.priceBookItems.id, payload.priceBookItemId)))
        .limit(1);
      priceBookItemId = item?.id ?? null;
    }
    const [row] = await db
      .insert(schema.visitParts)
      .values({
        organizationId: caller.ctx.orgId,
        visitId: visit.id,
        description: payload.description,
        quantity: payload.quantity,
        kind: payload.kind,
        priceBookItemId,
        source: priceBookItemId ? "price_book" : "manual",
        clientId: payload.clientId,
        createdByUserId: caller.ctx.userId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.visitParts.id });
    // Only when a row was actually inserted. onConflictDoNothing returns
    // nothing on a replay, which is exactly the signal needed here: a replayed
    // part.add must not take a second unit off the van.
    if (row) await drawDownFromVan(db, caller, row.id, priceBookItemId, payload.quantity);
    await refreshSalesOrder(db, caller.ctx.orgId, visit.workOrderId);
    return { entityId: row?.id };
  },

  "part.remove": async (db, caller, visit, payload) => {
    const [removed] = await db
      .delete(schema.visitParts)
      .where(
        and(
          eq(schema.visitParts.organizationId, caller.ctx.orgId),
          eq(schema.visitParts.visitId, visit.id),
          eq(schema.visitParts.clientId, payload.clientId),
          // Their own line only. Two technicians share a visit on a big job,
          // and a delete reaches straight into what gets invoiced — taking a
          // colleague's part off the bill is not a correction, and the office
          // would have no idea it happened.
          eq(schema.visitParts.createdByUserId, caller.ctx.userId),
        ),
      )
      .returning({ id: schema.visitParts.id, priceBookItemId: schema.visitParts.priceBookItemId, quantity: schema.visitParts.quantity });
    // Put it back, as a new movement rather than by deleting the old one. The
    // ledger is append-only: what happened is that a part was taken off the van
    // and then put back, and both of those are true.
    if (removed) await returnToVan(db, caller, removed.priceBookItemId, removed.quantity);
    await refreshSalesOrder(db, caller.ctx.orgId, visit.workOrderId);
    return {};
  },

  "comment.add": async (db, caller, visit, payload) => {
    const [row] = await db
      .insert(schema.workOrderComments)
      .values({
        organizationId: caller.ctx.orgId,
        workOrderId: visit.workOrderId,
        visitId: visit.id,
        body: payload.body,
        // A technician's comment defaults to something they can read back, and
        // widening it to the customer is not their call — the office does that.
        visibility: TECHNICIAN_COMMENT_VISIBILITY,
        authorUserId: caller.ctx.userId,
        authorName: caller.ctx.userName,
        clientId: payload.clientId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.workOrderComments.id });
    return { entityId: row?.id };
  },

  "note.add": async (db, caller, visit, payload) => {
    const [row] = await db
      .insert(schema.visitNotes)
      .values({
        organizationId: caller.ctx.orgId,
        visitId: visit.id,
        body: payload.body,
        visibility: payload.visibility,
        authorUserId: caller.ctx.userId,
        clientId: payload.clientId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.visitNotes.id });
    return { entityId: row?.id };
  },

  /**
   * Puts the job on a different piece of equipment.
   *
   * Only equipment at the same site. That boundary is the whole safety of the
   * feature: pointing a job at a machine on somebody else's premises would
   * move its service history and its warranty cover with it, and a mistyped
   * tap should not be able to do that. A job with no site recorded takes the
   * site from the equipment instead, which is what the office form does.
   */
  "visit.asset": async (db, caller, visit, payload) => {
    const [workOrder] = await db
      .select({ id: schema.workOrders.id, locationId: schema.workOrders.locationId })
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, caller.ctx.orgId), eq(schema.workOrders.id, visit.workOrderId)))
      .limit(1);
    if (!workOrder) throw new Rejected("NOT_FOUND", "That job isn't here any more.");

    if (payload.assetId === null) {
      await db
        .update(schema.workOrders)
        .set({ assetId: null })
        .where(and(eq(schema.workOrders.organizationId, caller.ctx.orgId), eq(schema.workOrders.id, workOrder.id)));
      await refreshSalesOrder(db, caller.ctx.orgId, visit.workOrderId);
      return {};
    }

    const [asset] = await db
      .select({ id: schema.assets.id, locationId: schema.assets.locationId, name: schema.assets.name })
      .from(schema.assets)
      .where(
        and(
          eq(schema.assets.organizationId, caller.ctx.orgId),
          eq(schema.assets.id, payload.assetId),
          isNull(schema.assets.archivedAt),
        ),
      )
      .limit(1);
    if (!asset) throw new Rejected("NOT_FOUND", "That equipment isn't on this system.");
    if (workOrder.locationId && asset.locationId !== workOrder.locationId) {
      throw new Rejected("FORBIDDEN", "That equipment is at a different site.");
    }

    await db
      .update(schema.workOrders)
      .set({ assetId: asset.id, ...(workOrder.locationId ? {} : { locationId: asset.locationId }) })
      .where(and(eq(schema.workOrders.organizationId, caller.ctx.orgId), eq(schema.workOrders.id, workOrder.id)));
    // The price book matches parts by the asset's category, so what the job is
    // on changes what the job is worth.
    await refreshSalesOrder(db, caller.ctx.orgId, visit.workOrderId);
    return { entityId: asset.id };
  },

  /**
   * Registers equipment that was never on the asset register.
   *
   * It lands at the job's site, because that is where the technician is
   * standing. A job with no site recorded has nowhere to put it, and guessing
   * would be worse than refusing.
   */
  "asset.create": async (db, caller, visit, payload) => {
    const [workOrder] = await db
      .select({ id: schema.workOrders.id, locationId: schema.workOrders.locationId })
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, caller.ctx.orgId), eq(schema.workOrders.id, visit.workOrderId)))
      .limit(1);
    if (!workOrder?.locationId) {
      throw new Rejected("FORBIDDEN", "This job has no site on it, so there is nowhere to add equipment.");
    }

    const [asset] = await db
      .insert(schema.assets)
      .values({
        organizationId: caller.ctx.orgId,
        locationId: workOrder.locationId,
        name: payload.name,
        category: normalizeCategory(payload.category),
        manufacturer: payload.manufacturer ?? "",
        model: payload.model ?? "",
        serial: payload.serial ?? "",
        // So the office can see which of these came off a nameplate in the field.
        source: "field",
      })
      .returning({ id: schema.assets.id });

    if (payload.attachToJob) {
      await db
        .update(schema.workOrders)
        .set({ assetId: asset.id })
        .where(and(eq(schema.workOrders.organizationId, caller.ctx.orgId), eq(schema.workOrders.id, workOrder.id)));
      await refreshSalesOrder(db, caller.ctx.orgId, visit.workOrderId);
    }
    return { entityId: asset.id };
  },

  "deficiency.add": async (db, caller, visit, payload) => {
    const [workOrder] = await db
      .select({ assetId: schema.workOrders.assetId, locationId: schema.workOrders.locationId, customerId: schema.workOrders.customerId })
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, caller.ctx.orgId), eq(schema.workOrders.id, visit.workOrderId)))
      .limit(1);
    // A write-up can name a different unit at the same site. Checked against
    // this company and that site, because an id off a phone is an id off a
    // phone; anything unrecognised falls back to the job's own equipment
    // rather than being refused, since the finding itself is still true.
    let namedAsset: string | null = null;
    if (payload.assetId) {
      const [other] = await db
        .select({ id: schema.assets.id })
        .from(schema.assets)
        .where(
          and(
            eq(schema.assets.organizationId, caller.ctx.orgId),
            eq(schema.assets.id, payload.assetId),
            workOrder?.locationId ? eq(schema.assets.locationId, workOrder.locationId) : isNull(schema.assets.id),
          ),
        )
        .limit(1);
      namedAsset = other?.id ?? null;
    }

    const [row] = await db
      .insert(schema.deficiencies)
      .values({
        organizationId: caller.ctx.orgId,
        visitId: visit.id,
        workOrderId: visit.workOrderId,
        assetId: namedAsset ?? workOrder?.assetId ?? null,
        locationId: workOrder?.locationId ?? null,
        customerId: workOrder?.customerId ?? null,
        title: payload.title,
        detail: payload.detail ?? "",
        severity: payload.severity,
        estimateCents: payload.estimateCents ?? null,
        partsNeeded: payload.partsNeeded ?? "",
        proposedParts: payload.proposedParts ?? [],
        estimatedLaborMinutes: payload.estimatedLaborMinutes ?? null,
        reportedByUserId: caller.ctx.userId,
        clientId: payload.clientId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.deficiencies.id });
    return { entityId: row?.id };
  },

  "deficiency.update": async (db, caller, visit, payload) => {
    // Scoped to this visit as well as this company: a technician may correct
    // what they wrote on the job they are on, and nothing else. Addressed by
    // the phone's clientId rather than the row id, so an edit queued with no
    // signal still finds its row.
    const [row] = await db
      .update(schema.deficiencies)
      .set({
        title: payload.title,
        detail: payload.detail ?? "",
        severity: payload.severity,
        estimateCents: payload.estimateCents ?? null,
        partsNeeded: payload.partsNeeded ?? "",
        proposedParts: payload.proposedParts ?? [],
        estimatedLaborMinutes: payload.estimatedLaborMinutes ?? null,
      })
      .where(
        and(
          eq(schema.deficiencies.organizationId, caller.ctx.orgId),
          eq(schema.deficiencies.visitId, visit.id),
          eq(schema.deficiencies.clientId, payload.clientId),
          // What they themselves wrote up, not a colleague's wording on the
          // same visit.
          eq(schema.deficiencies.reportedByUserId, caller.ctx.userId),
          // Only while it is still waiting to be triaged. Once the office has
          // quoted it or raised work from it, the wording is part of a
          // decision somebody else made and a late edit would rewrite it.
          eq(schema.deficiencies.status, "open"),
        ),
      )
      .returning({ id: schema.deficiencies.id });
    if (row) return { entityId: row.id };

    // Nothing changed. Three different reasons, needing three different things
    // from the technician, so find out which before answering.
    const [existing] = await db
      .select({ status: schema.deficiencies.status, reportedByUserId: schema.deficiencies.reportedByUserId })
      .from(schema.deficiencies)
      .where(
        and(
          eq(schema.deficiencies.organizationId, caller.ctx.orgId),
          eq(schema.deficiencies.visitId, visit.id),
          eq(schema.deficiencies.clientId, payload.clientId),
        ),
      )
      .limit(1);
    if (!existing) throw new Rejected("NOT_FOUND", "That write-up isn't here any more.");
    if (existing.reportedByUserId !== caller.ctx.userId) {
      throw new Rejected("FORBIDDEN", "Someone else wrote that one up, so it can't be changed here.");
    }
    throw new Rejected(
      "FORBIDDEN",
      "The office has already picked this one up, so it can't be changed. Message them instead.",
    );
  },
};

/**
 * Takes a part off the technician's van when they log it on a job.
 *
 * Silent in every case where there is nothing sensible to move: the part was
 * typed in rather than picked off the book, the item is not one the company
 * keeps stock of, or this technician has not been given a van. None of those
 * is an error — a van is optional, and plenty of parts are bought to order.
 *
 * It never refuses. A technician logging a part the van is not recorded as
 * holding is reporting what they actually fitted; the van's figure was stale,
 * not the work. The balance goes negative and the office sees it flagged.
 * Refusing would be worse than wrong here: part.add is reached offline, and a
 * rejection is terminal — the phone would drop the record of real work.
 */
async function drawDownFromVan(
  db: Db,
  caller: FieldCaller,
  visitPartId: string,
  priceBookItemId: string | null,
  quantity: number,
): Promise<void> {
  if (!priceBookItemId) return;
  const item = await stockedItem(db, caller.ctx.orgId, priceBookItemId);
  if (!item) return;
  const vanId = await vanForTechnician(db, caller.ctx.orgId, caller.technicianId);
  if (!vanId) return;

  await db.insert(schema.stockMovements).values({
    organizationId: caller.ctx.orgId,
    stockLocationId: vanId,
    priceBookItemId: item.id,
    quantity: -Math.abs(quantity),
    reason: "consumption",
    unitCostCents: item.unitCostCents,
    visitPartId,
    createdByUserId: caller.ctx.userId,
  });
}

/** The other half: a part retracted from a job goes back on the van. */
async function returnToVan(
  db: Db,
  caller: FieldCaller,
  priceBookItemId: string | null,
  quantity: number,
): Promise<void> {
  if (!priceBookItemId) return;
  const item = await stockedItem(db, caller.ctx.orgId, priceBookItemId);
  if (!item) return;
  const vanId = await vanForTechnician(db, caller.ctx.orgId, caller.technicianId);
  if (!vanId) return;

  await db.insert(schema.stockMovements).values({
    organizationId: caller.ctx.orgId,
    stockLocationId: vanId,
    priceBookItemId: item.id,
    quantity: Math.abs(quantity),
    reason: "correction",
    unitCostCents: item.unitCostCents,
    note: "Part taken back off a job",
    createdByUserId: caller.ctx.userId,
  });
}

/** Closes this technician's running clocks on the visit at the given instant. */
async function closeRunningClocks(db: Db, caller: FieldCaller, visitId: string, at: Date): Promise<void> {
  await db
    .update(schema.timeEntries)
    .set({
      endedAt: at,
      minutes: sql`greatest(0, round(extract(epoch from (${at.toISOString()}::timestamptz - ${schema.timeEntries.startedAt})) / 60))::int`,
    })
    .where(
      and(
        eq(schema.timeEntries.organizationId, caller.ctx.orgId),
        eq(schema.timeEntries.visitId, visitId),
        eq(schema.timeEntries.technicianId, caller.technicianId),
        isNull(schema.timeEntries.endedAt),
      ),
    );
}

/**
 * time.stop and time.manual are the same write: a complete, closed entry.
 *
 * The minutes are worked out here from the two instants, not taken from the
 * payload: the phone's figure is only ever an estimate of the same thing, and
 * a client that sends 480 minutes against a ten-minute span must not be billed.
 */
async function stopClock(
  db: Db,
  caller: FieldCaller,
  visit: VisitRow,
  payload: { clientId: string; kind: "travel" | "labor" | "break"; startedAt: string; endedAt: string; minutes: number; note?: string },
  stopsTheClock: boolean,
): Promise<Applied> {
  const startedAt = new Date(payload.startedAt);
  const endedAt = new Date(payload.endedAt);
  if (endedAt.getTime() < startedAt.getTime()) throw new Rejected("VALIDATION", "That time entry ends before it starts.");
  const minutes = Math.round((endedAt.getTime() - startedAt.getTime()) / 60_000);
  if (minutes > 24 * 60) throw new Rejected("VALIDATION", "A single time entry can't be longer than a day.");

  // Upsert rather than update: the time.start may never have been delivered,
  // and the payload carries everything needed to create the entry outright.
  const [row] = await db
    .insert(schema.timeEntries)
    .values({
      organizationId: caller.ctx.orgId,
      visitId: visit.id,
      technicianId: caller.technicianId,
      kind: payload.kind,
      startedAt,
      endedAt,
      minutes,
      billable: payload.kind !== "break",
      note: payload.note ?? "",
      clientId: payload.clientId,
    })
    .onConflictDoUpdate({
      target: [schema.timeEntries.organizationId, schema.timeEntries.clientId],
      set: { endedAt, minutes, note: payload.note ?? "" },
    })
    .returning({ id: schema.timeEntries.id });

  // "Stop" means the clock is stopped, whichever entry the phone thought was
  // running. Without this an old build that lost track of the entry's id would
  // leave the original running and add a closed copy beside it.
  if (stopsTheClock) await closeRunningClocks(db, caller, visit.id, endedAt);

  await refreshSalesOrder(db, caller.ctx.orgId, visit.workOrderId);
  return { entityId: row?.id };
}

export async function POST(request: Request) {
  const db = await getDb();
  const caller = await authenticate(db);
  if (caller instanceof Response) return caller;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ code: "MALFORMED", message: "Could not read the request." }, 400);
  }
  const parsed = SyncRequest.safeParse(body);
  if (!parsed.success) return json({ code: "MALFORMED", message: "That batch isn't in the expected shape." }, 400);

  await db
    .insert(schema.devices)
    .values({
      organizationId: caller.ctx.orgId,
      userId: caller.ctx.userId,
      deviceId: parsed.data.deviceId,
      userAgent: request.headers.get("user-agent")?.slice(0, 300) ?? "",
      appVersion: parsed.data.clientVersion ?? "",
    })
    .onConflictDoUpdate({
      target: [schema.devices.organizationId, schema.devices.deviceId],
      // Only when it was last heard from. Not the user: a deviceId is a phone,
      // generated once and kept, so re-stamping it on every batch lets whoever
      // posted last take ownership of the device record — and on a shared van
      // tablet that quietly rewrites who was carrying it.
      set: { lastSeenAt: new Date() },
    });

  // Applied in the order the device recorded them, one transaction each: a
  // single bad item must not roll back a technician's whole afternoon.
  const ordered = [...parsed.data.mutations].sort((a, b) => a.seq - b.seq);
  const results: MutationResult[] = [];
  for (const envelope of ordered) {
    results.push(await applyOne(db, caller, envelope as Mutation));
  }

  return json({ serverTime: new Date().toISOString(), results });
}

/**
 * One mutation, one transaction. The ledger claim, the write it describes and
 * the stored result commit together or not at all: a crash halfway can never
 * leave a claim that says "applied" over work that never happened, which the
 * phone's retry would then be told to forget about.
 */
async function applyOne(db: Db, caller: FieldCaller, envelope: Mutation): Promise<MutationResult> {
  return db.transaction(async (tx) => {
    // Looked up before the claim is written, because the claim references the
    // visit: a job that was deleted while the phone was offline would otherwise
    // fail the foreign key as a 500, and a 500 makes the phone resend the whole
    // batch forever. A missing visit is a terminal rejection of this one item.
    const visit = await findVisit(tx, caller, envelope.visitId);
    // Decided before the claim is written: the ownership rule looks for an
    // earlier applied mutation by this technician on this visit, and the claim
    // for this very mutation would otherwise count as one.
    let refused: Rejected | null = null;
    if (visit) {
      try {
        await assertOwnership(tx, caller, visit);
      } catch (error) {
        if (!(error instanceof Rejected)) throw error;
        refused = error;
      }
    }

    // The ledger row is the lock: two retries racing each other cannot both
    // apply, whichever loses waits for the first to commit and reads its result.
    const [claim] = await tx
      .insert(schema.syncMutations)
      .values({
        organizationId: caller.ctx.orgId,
        userId: caller.ctx.userId,
        clientMutationId: envelope.id,
        deviceId: envelope.deviceId,
        type: envelope.type,
        visitId: visit?.id ?? null,
        seq: envelope.seq,
        status: "applied",
        clientTimestamp: new Date(envelope.clientTimestamp),
      })
      .onConflictDoNothing()
      .returning({ id: schema.syncMutations.id });

    if (!claim) {
      const [prior] = await tx
        .select({ resultJson: schema.syncMutations.resultJson, status: schema.syncMutations.status, errorCode: schema.syncMutations.errorCode, errorMessage: schema.syncMutations.errorMessage })
        .from(schema.syncMutations)
        .where(
          and(
            eq(schema.syncMutations.organizationId, caller.ctx.orgId),
            eq(schema.syncMutations.clientMutationId, envelope.id),
          ),
        )
        .limit(1);
      if (prior?.status === "rejected") {
        return { id: envelope.id, status: "rejected", code: prior.errorCode ?? "VALIDATION", message: prior.errorMessage ?? "" };
      }
      // The original result, byte for byte. The client treats replayed exactly
      // like applied, which is the entire point of the ledger.
      return { id: envelope.id, status: "replayed", ...(prior?.resultJson as object) };
    }

    const fail = async (code: string, message: string): Promise<MutationResult> => {
      await tx
        .update(schema.syncMutations)
        .set({ status: "rejected", errorCode: code, errorMessage: message })
        .where(eq(schema.syncMutations.id, claim.id));
      return { id: envelope.id, status: "rejected", code, message };
    };

    const schemaFor = MUTATION_SCHEMAS[envelope.type];
    const payload = schemaFor.safeParse(envelope.payload);
    if (!payload.success) return fail("VALIDATION", "That isn't something the office can accept.");
    if (!visit) return fail("NOT_FOUND", "That job no longer exists.");
    if (refused) return fail(refused.code, refused.message);

    try {
      const applier = APPLIERS[envelope.type] as (
        db: Db,
        caller: FieldCaller,
        visit: VisitRow,
        payload: unknown,
      ) => Promise<Applied>;
      // A savepoint around the write itself, so a rejection that comes after
      // the applier has touched a row undoes that row and keeps the claim.
      const applied = await tx.transaction((sp) => applier(sp, caller, visit, payload.data));
      const result = { entityId: applied.entityId, warning: applied.warning };
      await tx
        .update(schema.syncMutations)
        .set({ resultJson: result as Record<string, unknown> })
        .where(eq(schema.syncMutations.id, claim.id));
      return { id: envelope.id, status: "applied", ...result };
    } catch (error) {
      if (error instanceof Rejected) return fail(error.code, error.message);
      // Anything else rolls the whole transaction back, claim included, so the
      // phone's retry gets a fresh attempt rather than a false "already done".
      throw error;
    }
  });
}
