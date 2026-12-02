import "server-only";
import { and, asc, desc, eq, inArray, isNull, lte, ne, type SQLWrapper } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { ProposedPart } from "@/lib/domain/deficiency-parts";
import type { VisitOutcome, VisitStatus, WorkOrderPriority } from "@/db/schema";
import { OPEN_DEFICIENCY_STATUSES } from "@/lib/domain/pricing";

// What a technician's phone needs. Deliberately a small, flat, serialisable
// shape rather than the board's: this is the payload the app caches and later
// reads offline, so every field has to be worth its bytes and nothing may be a
// Drizzle object with methods on it.

const {
  visits,
  workOrders,
  customers,
  locations,
  assets,
  trades,
  technicians,
  timeEntries,
  visitParts,
  visitNotes,
  attachments,
  visitSignoffs,
  deficiencies,
  priceBookItems,
  users,
} = schema;

export interface FieldVisit {
  id: string;
  workOrderId: string;
  seq: number;
  status: VisitStatus;
  scheduledDate: string | null;
  startMinute: number | null;
  durationMinutes: number;
  arrivalWindowMinutes: number;
  lockVersion: number;
  outcome: VisitOutcome | null;
  workPerformed: string;
  recommendations: string;
  arrivedAt: string | null;
  completedAt: string | null;
  heldAt: string | null;

  number: string;
  title: string;
  reportedProblem: string;
  priority: WorkOrderPriority;
  poNumber: string;
  nteCents: number | null;

  customerName: string | null;
  locationId: string | null;
  siteName: string | null;
  siteAddress: string | null;
  siteContactName: string | null;
  siteContactPhone: string | null;
  siteAccessNotes: string | null;

  assetId: string | null;
  assetName: string | null;
  assetCategory: string | null;
  assetManufacturer: string | null;
  assetModel: string | null;
  assetSerial: string | null;
  tradeName: string | null;
}

/** The technician profile behind a signed-in user, or null if they have none. */
export async function getTechnicianForUser(db: Db, orgId: string, userId: string) {
  const [row] = await db
    .select({
      id: technicians.id,
      displayName: technicians.displayName,
      shiftStartMinute: technicians.shiftStartMinute,
      shiftEndMinute: technicians.shiftEndMinute,
      active: technicians.active,
    })
    .from(technicians)
    .where(and(eq(technicians.organizationId, orgId), eq(technicians.userId, userId)))
    .limit(1);
  return row ?? null;
}

const visitSelection = {
  id: visits.id,
  workOrderId: visits.workOrderId,
  seq: visits.seq,
  status: visits.status,
  scheduledDate: visits.scheduledDate,
  startMinute: visits.startMinute,
  durationMinutes: visits.durationMinutes,
  arrivalWindowMinutes: visits.arrivalWindowMinutes,
  lockVersion: visits.lockVersion,
  outcome: visits.outcome,
  workPerformed: visits.workPerformed,
  recommendations: visits.recommendations,
  arrivedAt: visits.arrivedAt,
  completedAt: visits.completedAt,
  heldAt: visits.heldAt,
  number: workOrders.number,
  title: workOrders.title,
  reportedProblem: workOrders.reportedProblem,
  priority: workOrders.priority,
  poNumber: workOrders.poNumber,
  nteCents: workOrders.nteCents,
  customerName: customers.name,
  locationId: workOrders.locationId,
  siteName: locations.name,
  siteAddress: locations.address,
  siteContactName: locations.contactName,
  siteContactPhone: locations.contactPhone,
  siteAccessNotes: locations.accessNotes,
  assetId: assets.id,
  assetName: assets.name,
  assetCategory: assets.category,
  assetManufacturer: assets.manufacturer,
  assetModel: assets.model,
  assetSerial: assets.serial,
  tradeName: trades.name,
};

/**
 * The technician app's shared join, with the organization predicate built in.
 *
 * `orgId` is a required parameter and the extra conditions are arguments rather
 * than a chained `.where()`, because drizzle's `.where()` replaces the clause
 * instead of adding to it: a caller that chained its own would have silently
 * dropped the organization filter. Taking the conditions here means the scope
 * cannot be left off, and every row this join can return is one this
 * organization owns.
 */
function fieldVisitQuery(db: Db, orgId: string, ...conditions: (SQLWrapper | undefined)[]) {
  return db
    .select(visitSelection)
    .from(visits)
    .innerJoin(workOrders, eq(workOrders.id, visits.workOrderId))
    .leftJoin(customers, eq(customers.id, workOrders.customerId))
    .leftJoin(locations, eq(locations.id, workOrders.locationId))
    .leftJoin(assets, eq(assets.id, workOrders.assetId))
    .leftJoin(trades, eq(trades.id, workOrders.tradeId))
    .where(and(eq(visits.organizationId, orgId), ...conditions));
}

export interface SiteAsset {
  id: string;
  name: string;
  category: string;
  manufacturer: string;
  model: string;
  serial: string;
  /** Write-ups still waiting on somebody, which is what a technician needs to see. */
  openDeficiencies: number;
}

/**
 * Everything standing at one site.
 *
 * Org-scoped, like every query here. Not narrowed to sites the technician has
 * a visit at: the field app already hands every technician the whole price
 * book, and a technician who can see a site's equipment is staff standing in
 * the building. The tenancy boundary is the one that matters.
 */
export async function listSiteEquipment(db: Db, orgId: string, locationId: string): Promise<SiteAsset[]> {
  const rows = await db
    .select({
      id: assets.id,
      name: assets.name,
      category: assets.category,
      manufacturer: assets.manufacturer,
      model: assets.model,
      serial: assets.serial,
    })
    .from(assets)
    .where(and(eq(assets.organizationId, orgId), eq(assets.locationId, locationId), isNull(assets.archivedAt)))
    .orderBy(asc(assets.category), asc(assets.name));

  // One query for the whole site rather than one per machine: a kitchen has
  // thirty pieces of equipment and this screen lists all of them.
  const open = await db
    .select({ assetId: deficiencies.assetId, status: deficiencies.status })
    .from(deficiencies)
    .where(and(eq(deficiencies.organizationId, orgId), inArray(deficiencies.status, OPEN_DEFICIENCY_STATUSES)));

  const counts = new Map<string, number>();
  for (const row of open) {
    if (row.assetId) counts.set(row.assetId, (counts.get(row.assetId) ?? 0) + 1);
  }
  return rows.map((row) => ({ ...row, openDeficiencies: counts.get(row.id) ?? 0 }));
}

export interface FieldAssetDeficiency {
  id: string;
  title: string;
  detail: string;
  severity: string;
  status: string;
  reportedAt: Date;
  reportedByName: string | null;
}

export interface FieldAsset {
  id: string;
  name: string;
  category: string;
  manufacturer: string;
  model: string;
  serial: string;
  notes: string;
  locationId: string | null;
  siteName: string | null;
  deficiencies: FieldAssetDeficiency[];
}

/** One machine: its nameplate, and everything written up against it. */
export async function getFieldAsset(db: Db, orgId: string, assetId: string): Promise<FieldAsset | null> {
  const [asset] = await db
    .select({
      id: assets.id,
      name: assets.name,
      category: assets.category,
      manufacturer: assets.manufacturer,
      model: assets.model,
      serial: assets.serial,
      notes: assets.notes,
      locationId: assets.locationId,
      siteName: locations.name,
    })
    .from(assets)
    .leftJoin(locations, eq(locations.id, assets.locationId))
    .where(and(eq(assets.organizationId, orgId), eq(assets.id, assetId)))
    .limit(1);
  if (!asset) return null;

  const found = await db
    .select({
      id: deficiencies.id,
      title: deficiencies.title,
      detail: deficiencies.detail,
      severity: deficiencies.severity,
      status: deficiencies.status,
      reportedAt: deficiencies.reportedAt,
      reportedByName: users.name,
    })
    .from(deficiencies)
    .leftJoin(users, eq(users.id, deficiencies.reportedByUserId))
    .where(and(eq(deficiencies.organizationId, orgId), eq(deficiencies.assetId, assetId)))
    .orderBy(desc(deficiencies.reportedAt));

  return { ...asset, deficiencies: found };
}

/** Dates are sent as plain strings so the payload survives JSON unchanged. */
function toFieldVisit(row: Record<string, unknown>): FieldVisit {
  const arrivedAt = row.arrivedAt as Date | null;
  const completedAt = row.completedAt as Date | null;
  const heldAt = row.heldAt as Date | null;
  return {
    ...(row as unknown as FieldVisit),
    arrivedAt: arrivedAt ? arrivedAt.toISOString() : null,
    completedAt: completedAt ? completedAt.toISOString() : null,
    heldAt: heldAt ? heldAt.toISOString() : null,
  };
}

/** Statuses a technician never sees: not theirs to do, or already called off. */
const HIDDEN_FROM_FIELD: VisitStatus[] = ["unassigned", "cancelled"];

/** Jobs a technician is finished with. Still shown for the day, never carried over. */
const FINISHED: VisitStatus[] = ["completed", "cancelled"];

/**
 * What is on a technician's phone.
 *
 * The rule is the date, not the status: anything on today's board is theirs to
 * work, the moment dispatch puts it there. No send step, because a dispatcher
 * building today's run is making decisions the technician needs now.
 *
 * Tomorrow is deliberately absent. Dispatch rearranges future days constantly
 * and none of that churn is a technician's problem, so the phone shows one day
 * and the work still open from before it.
 */
export async function loadTechnicianDay(db: Db, orgId: string, technicianId: string, today: string): Promise<FieldVisit[]> {
  const rows = await fieldVisitQuery(
    db,
    orgId,
    eq(visits.technicianId, technicianId),
    lte(visits.scheduledDate, today),
    // Parked by dispatch: still open, still assigned, deliberately not on
    // the phone until somebody releases it.
    isNull(visits.heldAt),
  ).orderBy(asc(visits.scheduledDate), asc(visits.startMinute));

  return rows
    .filter((r) => {
      if (HIDDEN_FROM_FIELD.includes(r.status)) return false;
      if (r.scheduledDate === today) return true;
      // An earlier job that was never finished stays until it is. Dropping it
      // at midnight would mean a technician who forgot to close a job at six
      // o'clock could never close it, and the office would never be paid for it.
      return !FINISHED.includes(r.status);
    })
    .map(toFieldVisit);
}

/** Jobs from before today that the technician still has to close out. */
export function carriedOver(dayVisits: FieldVisit[], today: string): FieldVisit[] {
  return dayVisits.filter((v) => v.scheduledDate !== null && v.scheduledDate < today);
}

export async function getFieldVisit(db: Db, orgId: string, technicianId: string, visitId: string): Promise<FieldVisit | null> {
  const [row] = await fieldVisitQuery(db, orgId, eq(visits.id, visitId), eq(visits.technicianId, technicianId)).limit(1);
  return row ? toFieldVisit(row) : null;
}

export interface VisitWork {
  timeEntries: {
    id: string;
    /** The phone's own id for the entry: what a time.stop has to carry to close it. */
    clientId: string;
    kind: "travel" | "labor" | "break";
    startedAt: string;
    endedAt: string | null;
    minutes: number | null;
    billable: boolean;
    note: string;
  }[];
  parts: { id: string; description: string; kind: string; quantity: number; unitPriceCents: number | null; source: string }[];
  notes: { id: string; body: string; visibility: string; createdAt: string }[];
  photos: { id: string; label: string; kind: string; createdAt: string }[];
  deficiencies: {
    id: string;
    /** The phone's own id for the row: how an edit addresses it. */
    clientId: string;
    title: string;
    detail: string;
    severity: string;
    status: string;
    estimateCents: number | null;
    /** Free text from before parts were listed individually. */
    partsNeeded: string;
    /** One entry per part they looked up; each becomes a line on the quote. */
    proposedParts: ProposedPart[];
    estimatedLaborMinutes: number | null;
  }[];
  signoff: { signerName: string; signerTitle: string; signedAt: string } | null;
}

/** Everything recorded against one visit, for the job screen. */
export async function loadVisitWork(db: Db, orgId: string, visitId: string): Promise<VisitWork> {
  const [entries, parts, notes, photos, found, signoff] = await Promise.all([
    db
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.organizationId, orgId), eq(timeEntries.visitId, visitId)))
      .orderBy(asc(timeEntries.startedAt)),
    db
      .select()
      .from(visitParts)
      .where(and(eq(visitParts.organizationId, orgId), eq(visitParts.visitId, visitId)))
      .orderBy(asc(visitParts.createdAt)),
    db
      .select()
      .from(visitNotes)
      .where(and(eq(visitNotes.organizationId, orgId), eq(visitNotes.visitId, visitId)))
      .orderBy(asc(visitNotes.createdAt)),
    db
      .select()
      .from(attachments)
      .where(and(eq(attachments.organizationId, orgId), eq(attachments.visitId, visitId)))
      .orderBy(asc(attachments.createdAt)),
    db
      .select({
        id: deficiencies.id,
        clientId: deficiencies.clientId,
        title: deficiencies.title,
        detail: deficiencies.detail,
        severity: deficiencies.severity,
        status: deficiencies.status,
        estimateCents: deficiencies.estimateCents,
        partsNeeded: deficiencies.partsNeeded,
        proposedParts: deficiencies.proposedParts,
        estimatedLaborMinutes: deficiencies.estimatedLaborMinutes,
      })
      .from(deficiencies)
      .where(and(eq(deficiencies.organizationId, orgId), eq(deficiencies.visitId, visitId)))
      .orderBy(asc(deficiencies.reportedAt)),
    db
      .select()
      .from(visitSignoffs)
      .where(and(eq(visitSignoffs.organizationId, orgId), eq(visitSignoffs.visitId, visitId)))
      .limit(1),
  ]);

  return {
    timeEntries: entries.map((e) => ({
      id: e.id,
      clientId: e.clientId,
      kind: e.kind,
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt ? e.endedAt.toISOString() : null,
      minutes: e.minutes,
      billable: e.billable,
      note: e.note,
    })),
    parts: parts.map((p) => ({
      id: p.id,
      description: p.description,
      kind: p.kind,
      quantity: p.quantity,
      unitPriceCents: p.unitPriceCents,
      source: p.source,
    })),
    notes: notes.map((n) => ({
      id: n.id,
      body: n.body,
      visibility: n.visibility,
      createdAt: n.createdAt.toISOString(),
    })),
    photos: photos
      .filter((a) => a.kind !== "signature")
      .map((a) => ({ id: a.id, label: a.label, kind: a.kind, createdAt: a.createdAt.toISOString() })),
    deficiencies: found,
    signoff: signoff[0]
      ? {
          signerName: signoff[0].signerName,
          signerTitle: signoff[0].signerTitle,
          signedAt: signoff[0].signedAt.toISOString(),
        }
      : null,
  };
}

/**
 * The last few times we were at this piece of equipment.
 *
 * Genuinely useful standing in front of it: what was wrong last time and what
 * was done about it. Our own completed visits — this used to read a third
 * party's invoices, which made sense when the product audited vendors and
 * makes none now that we are the ones doing the work.
 *
 * No money in it. Technicians never see prices anywhere in this app.
 */
export async function recentAssetHistory(
  db: Db,
  orgId: string,
  assetId: string,
  /**
   * The visit being looked at, left out of its own history. Null when there is
   * no visit in context — on the equipment screen, where the technician is
   * reading the machine's record rather than working a job on it. It has to be
   * nullable rather than an empty string: the column is a uuid, and Postgres
   * rejects `id <> ''` outright.
   */
  excludeVisitId: string | null,
  limit = 3,
) {
  return db
    .select({
      id: visits.id,
      completedAt: visits.completedAt,
      outcome: visits.outcome,
      workPerformed: visits.workPerformed,
      number: workOrders.number,
      title: workOrders.title,
      technicianName: technicians.displayName,
    })
    .from(visits)
    .innerJoin(workOrders, eq(workOrders.id, visits.workOrderId))
    .leftJoin(technicians, eq(technicians.id, visits.technicianId))
    .where(
      and(
        eq(visits.organizationId, orgId),
        eq(workOrders.assetId, assetId),
        eq(visits.status, "completed"),
        excludeVisitId ? ne(visits.id, excludeVisitId) : undefined,
      ),
    )
    .orderBy(desc(visits.completedAt))
    .limit(limit);
}

/** The price book as a flat picker list for the technician's parts search. */
export async function listFieldPriceBook(db: Db, orgId: string) {
  const rows = await db
    .select({
      id: priceBookItems.id,
      name: priceBookItems.name,
      kind: priceBookItems.kind,
      unit: priceBookItems.unit,
    })
    .from(priceBookItems)
    .where(eq(priceBookItems.organizationId, orgId))
    .orderBy(asc(priceBookItems.name));
  return rows;
}
