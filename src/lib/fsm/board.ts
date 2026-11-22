import "server-only";
import { and, asc, eq, gte, isNull, lte, or, sql, type SQLWrapper } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { VisitHoldReason, VisitStatus, WorkOrderPriority } from "@/db/schema";

// The schedule board's data layer.
//
// Everything the board draws comes from one indexed query against
// visits_board_idx, plus one for the backlog and one for the technician rows.
// Keeping it to three queries is what lets the page stay a Server Component that
// re-runs on every navigation without a caching layer.

const { visits, workOrders, customers, locations, assets, trades, technicians, technicianTrades } = schema;

export interface BoardVisit {
  id: string;
  workOrderId: string;
  technicianId: string | null;
  seq: number;
  status: VisitStatus;
  scheduledDate: string | null;
  startMinute: number | null;
  durationMinutes: number;
  arrivalWindowMinutes: number;
  lockVersion: number;
  heldAt: Date | null;
  holdReason: VisitHoldReason | null;
  holdNote: string;
  // Work order context, flattened: a card has to render without a second lookup.
  number: string;
  title: string;
  priority: WorkOrderPriority;
  promisedBy: Date | null;
  needsReview: boolean;
  openedOn: string;
  nteCents: number | null;
  poNumber: string;
  customerId: string | null;
  customerName: string | null;
  siteName: string | null;
  siteAddress: string | null;
  assetName: string | null;
  tradeName: string | null;
  tradeCode: string | null;
}

export interface BoardTechnician {
  id: string;
  displayName: string;
  shiftStartMinute: number;
  shiftEndMinute: number;
  capacityMinutesPerDay: number;
  hasLogin: boolean;
  tradeCodes: string[];
}

export interface BoardData {
  technicians: BoardTechnician[];
  /** Visits with a technician and a date inside the requested range. */
  scheduled: BoardVisit[];
  /** Visits waiting to be scheduled: no technician, or no date. */
  backlog: BoardVisit[];
}

const visitSelection = {
  id: visits.id,
  workOrderId: visits.workOrderId,
  technicianId: visits.technicianId,
  seq: visits.seq,
  status: visits.status,
  scheduledDate: visits.scheduledDate,
  startMinute: visits.startMinute,
  durationMinutes: visits.durationMinutes,
  arrivalWindowMinutes: visits.arrivalWindowMinutes,
  lockVersion: visits.lockVersion,
  heldAt: visits.heldAt,
  holdReason: visits.holdReason,
  holdNote: visits.holdNote,
  number: workOrders.number,
  title: workOrders.title,
  priority: workOrders.priority,
  promisedBy: workOrders.promisedBy,
  needsReview: workOrders.needsReview,
  openedOn: workOrders.openedOn,
  nteCents: workOrders.nteCents,
  poNumber: workOrders.poNumber,
  customerId: workOrders.customerId,
  customerName: customers.name,
  siteName: locations.name,
  siteAddress: locations.address,
  assetName: assets.name,
  tradeName: trades.name,
  tradeCode: trades.code,
};

/**
 * The board's shared join, with the organization predicate built in.
 *
 * `orgId` is a required parameter and the extra conditions are arguments rather
 * than a chained `.where()`, because drizzle's `.where()` replaces the clause
 * instead of adding to it: a caller that chained its own would have silently
 * dropped the organization filter. Taking the conditions here means the scope
 * cannot be left off, and every row this join can return is one this
 * organization owns.
 */
function visitQuery(db: Db, orgId: string, ...conditions: (SQLWrapper | undefined)[]) {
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

/** Everything the board needs for one date, or one week when `toDate` is given. */
export async function loadBoard(db: Db, orgId: string, fromDate: string, toDate: string = fromDate): Promise<BoardData> {
  const [techRows, tradeRows, scheduled, backlog] = await Promise.all([
    db
      .select({
        id: technicians.id,
        displayName: technicians.displayName,
        shiftStartMinute: technicians.shiftStartMinute,
        shiftEndMinute: technicians.shiftEndMinute,
        capacityMinutesPerDay: technicians.capacityMinutesPerDay,
        userId: technicians.userId,
      })
      .from(technicians)
      .where(and(eq(technicians.organizationId, orgId), eq(technicians.active, true)))
      .orderBy(asc(technicians.sortOrder), asc(technicians.displayName)),
    db
      .select({ technicianId: technicianTrades.technicianId, code: trades.code, name: trades.name })
      .from(technicianTrades)
      .innerJoin(trades, eq(trades.id, technicianTrades.tradeId))
      .where(eq(technicianTrades.organizationId, orgId))
      .orderBy(asc(trades.sortOrder)),
    visitQuery(
      db,
      orgId,
      gte(visits.scheduledDate, fromDate),
      lte(visits.scheduledDate, toDate),
      // A cancelled visit keeps its slot in history but not on the board.
      sql`${visits.status} <> 'cancelled'`,
    ).orderBy(asc(visits.scheduledDate), asc(visits.startMinute)),
    visitQuery(
      db,
      orgId,
      or(isNull(visits.technicianId), isNull(visits.scheduledDate)),
      sql`${visits.status} not in ('completed', 'cancelled')`,
    ).orderBy(asc(workOrders.openedOn)),
  ]);

  const codesByTechnician = new Map<string, string[]>();
  for (const t of tradeRows) {
    const code = t.code || t.name.slice(0, 3).toUpperCase();
    const list = codesByTechnician.get(t.technicianId);
    if (list) list.push(code);
    else codesByTechnician.set(t.technicianId, [code]);
  }

  return {
    technicians: techRows.map((t) => ({
      id: t.id,
      displayName: t.displayName,
      shiftStartMinute: t.shiftStartMinute,
      shiftEndMinute: t.shiftEndMinute,
      capacityMinutesPerDay: t.capacityMinutesPerDay,
      hasLogin: t.userId !== null,
      tradeCodes: codesByTechnician.get(t.id) ?? [],
    })),
    // A visit can be dated but unassigned, which belongs in the backlog rather
    // than floating in a row that does not exist.
    scheduled: scheduled.filter((v) => v.technicianId !== null),
    backlog,
  };
}

/** One visit, enough to fill the detail drawer. */
export async function getBoardVisit(db: Db, orgId: string, visitId: string): Promise<BoardVisit | null> {
  const [row] = await visitQuery(db, orgId, eq(visits.id, visitId)).limit(1);
  return row ?? null;
}
