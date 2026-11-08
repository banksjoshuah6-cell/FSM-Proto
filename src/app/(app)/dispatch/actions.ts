"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { schema, type Db } from "@/db";
import type { VisitHoldReason, VisitStatus } from "@/db/schema";
import { authorize, logAudit, type Ctx } from "@/lib/dal";
import { isIsoDate } from "@/lib/domain/dates";
import { clampMinute, formatDuration, overlaps, snapMinutes } from "@/lib/domain/schedule";
import { canHold, canTransition, HOLD_REASON_LABEL, stampFor } from "@/lib/domain/visits";
import { isUuid } from "@/lib/validation";
import { refreshWorkOrderStatus } from "@/lib/fsm/work-orders";

// Dispatch owns who, when, and how long. Every one of these actions starts with
// authorize("manager") and scopes its write to the signed-in organization: the
// board hides buttons a viewer should not press, but hiding is never the
// protection.

export interface BoardResult {
  ok?: true;
  error?: string;
  /** Shown but not treated as a failure — a double-booking the dispatcher meant. */
  warning?: string;
}

/**
 * Writes conditioned on lock_version. Zero rows updated means someone else
 * moved this visit since the board was drawn, so the move is refused rather
 * than silently overwriting them.
 */
async function updateVisit(
  db: Db,
  ctx: Ctx,
  visitId: string,
  lockVersion: number | null,
  patch: Partial<typeof schema.visits.$inferInsert>,
): Promise<{ workOrderId: string } | null> {
  const [row] = await db
    .update(schema.visits)
    .set({ ...patch, lockVersion: sql`${schema.visits.lockVersion} + 1` })
    .where(
      and(
        eq(schema.visits.organizationId, ctx.orgId),
        eq(schema.visits.id, visitId),
        lockVersion === null ? sql`true` : eq(schema.visits.lockVersion, lockVersion),
      ),
    )
    .returning({ workOrderId: schema.visits.workOrderId });
  return row ?? null;
}

async function loadVisit(db: Db, ctx: Ctx, visitId: string) {
  const [row] = await db
    .select({
      id: schema.visits.id,
      workOrderId: schema.visits.workOrderId,
      technicianId: schema.visits.technicianId,
      status: schema.visits.status,
      scheduledDate: schema.visits.scheduledDate,
      startMinute: schema.visits.startMinute,
      durationMinutes: schema.visits.durationMinutes,
      lockVersion: schema.visits.lockVersion,
      heldAt: schema.visits.heldAt,
      number: schema.workOrders.number,
    })
    .from(schema.visits)
    .innerJoin(schema.workOrders, eq(schema.workOrders.id, schema.visits.workOrderId))
    .where(and(eq(schema.visits.organizationId, ctx.orgId), eq(schema.visits.id, visitId)))
    .limit(1);
  return row ?? null;
}

/** Does this land on top of other work already booked for that technician? */
async function findOverlap(
  db: Db,
  orgId: string,
  technicianId: string,
  date: string,
  startMinute: number,
  durationMinutes: number,
  excludeVisitId: string,
): Promise<boolean> {
  const others = await db
    .select({ id: schema.visits.id, startMinute: schema.visits.startMinute, durationMinutes: schema.visits.durationMinutes })
    .from(schema.visits)
    .where(
      and(
        eq(schema.visits.organizationId, orgId),
        eq(schema.visits.technicianId, technicianId),
        eq(schema.visits.scheduledDate, date),
        sql`${schema.visits.status} <> 'cancelled'`,
      ),
    );
  return others.some(
    (o) =>
      o.id !== excludeVisitId &&
      o.startMinute !== null &&
      overlaps({ startMinute, durationMinutes }, { startMinute: o.startMinute, durationMinutes: o.durationMinutes }),
  );
}

function revalidateBoard(workOrderId?: string): void {
  revalidatePath("/dispatch");
  revalidatePath("/work-orders");
  if (workOrderId) revalidatePath(`/work-orders/${workOrderId}`);
}

const RESCHEDULABLE: readonly VisitStatus[] = ["unassigned", "scheduled", "dispatched"];

/** The shortest and longest a single trip can be booked for. */
const MIN_VISIT_MINUTES = 15;
const MAX_VISIT_MINUTES = 12 * 60;

export interface ScheduleInput {
  visitId: string;
  technicianId: string;
  date: string;
  startMinute: number;
  durationMinutes?: number;
  lockVersion?: number;
}

/**
 * Puts a visit on the board, or moves it. One action for both: dragging a card
 * from the backlog and dragging it between rows are the same write, and having
 * one code path means the two cannot drift apart.
 */
export async function scheduleVisit(input: ScheduleInput): Promise<BoardResult> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(input.visitId) || !isUuid(input.technicianId)) return { error: "That job or technician doesn't exist." };
  if (!isIsoDate(input.date)) return { error: "That isn't a valid date." };

  const visit = await loadVisit(db, ctx, input.visitId);
  if (!visit) return { error: "That job doesn't exist." };

  // Only a job the technician has not picked up yet can be moved. Once they
  // have accepted it, are driving, or are on site, the schedule is history and
  // dragging the card would rewrite who did what; a finished job likewise.
  // Spelled out as a list rather than derived from canTransition(from, from),
  // which is always true and would guard nothing.
  if (!RESCHEDULABLE.includes(visit.status)) {
    return {
      error:
        visit.status === "completed" || visit.status === "cancelled"
          ? `A ${visit.status} job can't be rescheduled. Add another visit to the work order instead.`
          : "The technician has already picked that job up. Cancel it or add another visit instead.",
    };
  }

  const [technician] = await db
    .select({ id: schema.technicians.id, displayName: schema.technicians.displayName })
    .from(schema.technicians)
    .where(and(eq(schema.technicians.organizationId, ctx.orgId), eq(schema.technicians.id, input.technicianId)))
    .limit(1);
  if (!technician) return { error: "That technician doesn't exist." };

  // A dispatched job that changes hands goes back to scheduled: the new
  // technician has not been sent it, and the old one's phone must drop it.
  const changingHands = visit.technicianId !== null && visit.technicianId !== technician.id;
  const target: VisitStatus = visit.status === "dispatched" && !changingHands ? "dispatched" : "scheduled";

  const startMinute = snapMinutes(input.startMinute);
  const requested = Number.isFinite(input.durationMinutes) ? Math.round(input.durationMinutes as number) : visit.durationMinutes;
  const durationMinutes = Math.max(MIN_VISIT_MINUTES, Math.min(requested, MAX_VISIT_MINUTES));

  const row = await updateVisit(db, ctx, input.visitId, input.lockVersion ?? null, {
    technicianId: technician.id,
    scheduledDate: input.date,
    startMinute,
    durationMinutes,
    status: target,
    ...(target === "scheduled" ? { dispatchedAt: null } : {}),
    assignedByUserId: ctx.userId,
    assignedAt: new Date(),
  });
  if (!row) return { error: "Someone else just changed this job. The board has been refreshed." };

  await refreshWorkOrderStatus(db, ctx.orgId, row.workOrderId);
  await logAudit(db, ctx, `Scheduled ${visit.number} visit for ${technician.displayName}`, {
    type: "visit",
    id: input.visitId,
  });
  revalidateBoard(row.workOrderId);

  // Double-booking is allowed: dispatchers do it on purpose when two jobs are at
  // the same site, or when they intend to move one of them next.
  const clash = await findOverlap(db, ctx.orgId, technician.id, input.date, startMinute, durationMinutes, input.visitId);
  return clash ? { ok: true, warning: `${technician.displayName} is now double-booked at that time.` } : { ok: true };
}

/**
 * Changes when a visit starts and how long it is expected to take — the time
 * booked against the work order for this trip.
 *
 * Stretching a card on the board comes here, from either edge: dragging the
 * right edge leaves the start alone and makes the job longer, dragging the left
 * edge moves the start and keeps the end where it was. Both are the same write,
 * so the two cannot disagree.
 *
 * Deliberately separate from scheduleVisit, which refuses a job the technician
 * has already picked up. Re-planning how long something will take is exactly
 * what a dispatcher does once it is running late, so this is allowed right up
 * until the visit is closed — it changes no assignment and no status.
 */
export async function setVisitWindow(
  visitId: string,
  window: { startMinute?: number; durationMinutes: number },
  lockVersion?: number,
): Promise<BoardResult> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(visitId)) return { error: "That job doesn't exist." };
  if (!Number.isFinite(window.durationMinutes)) return { error: "That isn't a valid length." };

  const visit = await loadVisit(db, ctx, visitId);
  if (!visit) return { error: "That job doesn't exist." };
  if (visit.status === "completed" || visit.status === "cancelled") {
    return { error: `A ${visit.status} visit can't be re-timed. Add another visit to book more time.` };
  }

  const durationMinutes = Math.max(MIN_VISIT_MINUTES, Math.min(snapMinutes(window.durationMinutes), MAX_VISIT_MINUTES));
  // Only moved when the caller asked to: resizing the right edge must not
  // silently shunt the start of a job that has no time on the board yet.
  const startMinute =
    window.startMinute !== undefined && Number.isFinite(window.startMinute)
      ? clampMinute(snapMinutes(window.startMinute))
      : visit.startMinute;

  const row = await updateVisit(db, ctx, visitId, lockVersion ?? null, {
    durationMinutes,
    ...(startMinute !== null ? { startMinute } : {}),
  });
  if (!row) return { error: "Someone else just changed this job. The board has been refreshed." };

  await logAudit(db, ctx, `Re-timed ${visit.number} visit to ${formatDuration(durationMinutes)}`, {
    type: "visit",
    id: visitId,
  });
  revalidateBoard(row.workOrderId);

  // Stretching a job over the top of the next one is allowed and worth saying.
  if (visit.technicianId && visit.scheduledDate && startMinute !== null) {
    const clash = await findOverlap(
      db,
      ctx.orgId,
      visit.technicianId,
      visit.scheduledDate,
      startMinute,
      durationMinutes,
      visitId,
    );
    if (clash) return { ok: true, warning: "That now runs over another job on the same technician." };
  }
  return { ok: true };
}

/** Sends a visit back to the backlog, keeping the work order open. */
export async function unassignVisit(visitId: string, lockVersion?: number): Promise<BoardResult> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(visitId)) return { error: "That job doesn't exist." };

  const visit = await loadVisit(db, ctx, visitId);
  if (!visit) return { error: "That job doesn't exist." };
  if (!canTransition(visit.status, "unassigned", "dispatcher")) {
    return { error: "That job has already started. Cancel it instead." };
  }

  const row = await updateVisit(db, ctx, visitId, lockVersion ?? null, {
    technicianId: null,
    scheduledDate: null,
    startMinute: null,
    status: "unassigned",
    dispatchedAt: null,
    assignedByUserId: null,
    assignedAt: null,
  });
  if (!row) return { error: "Someone else just changed this job. The board has been refreshed." };

  await refreshWorkOrderStatus(db, ctx.orgId, row.workOrderId);
  await logAudit(db, ctx, `Returned ${visit.number} visit to the backlog`, { type: "visit", id: visitId });
  revalidateBoard(row.workOrderId);
  return { ok: true };
}

/**
 * Releases the visit to the technician's app. Until this happens the schedule is
 * dispatch's draft and the technician sees nothing, so a morning can be
 * rearranged without a phone buzzing every time.
 */
export async function dispatchVisit(visitId: string, lockVersion?: number): Promise<BoardResult> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(visitId)) return { error: "That job doesn't exist." };

  const visit = await loadVisit(db, ctx, visitId);
  if (!visit) return { error: "That job doesn't exist." };
  if (!visit.technicianId || !visit.scheduledDate) return { error: "Give the job a technician and a time first." };
  if (!canTransition(visit.status, "dispatched", "dispatcher")) {
    return { error: `A ${visit.status.replace("_", " ")} job can't be dispatched.` };
  }

  const stamp = stampFor("dispatched");
  const row = await updateVisit(db, ctx, visitId, lockVersion ?? null, {
    status: "dispatched",
    [stamp as string]: new Date(),
  });
  if (!row) return { error: "Someone else just changed this job. The board has been refreshed." };

  await refreshWorkOrderStatus(db, ctx.orgId, row.workOrderId);
  await logAudit(db, ctx, `Dispatched ${visit.number} visit`, { type: "visit", id: visitId });
  revalidateBoard(row.workOrderId);
  return { ok: true };
}

/** Pulls a dispatched visit back before the technician has accepted it. */
export async function recallVisit(visitId: string, lockVersion?: number): Promise<BoardResult> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(visitId)) return { error: "That job doesn't exist." };

  const visit = await loadVisit(db, ctx, visitId);
  if (!visit) return { error: "That job doesn't exist." };
  if (!canTransition(visit.status, "scheduled", "dispatcher")) {
    return { error: "The technician has already picked that job up." };
  }

  const row = await updateVisit(db, ctx, visitId, lockVersion ?? null, { status: "scheduled", dispatchedAt: null });
  if (!row) return { error: "Someone else just changed this job. The board has been refreshed." };

  await refreshWorkOrderStatus(db, ctx.orgId, row.workOrderId);
  await logAudit(db, ctx, `Recalled ${visit.number} visit`, { type: "visit", id: visitId });
  revalidateBoard(row.workOrderId);
  return { ok: true };
}

export async function cancelVisit(visitId: string, lockVersion?: number): Promise<BoardResult> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(visitId)) return { error: "That job doesn't exist." };

  const visit = await loadVisit(db, ctx, visitId);
  if (!visit) return { error: "That job doesn't exist." };
  if (!canTransition(visit.status, "cancelled", "dispatcher")) {
    return { error: "That visit is already finished." };
  }

  const row = await updateVisit(db, ctx, visitId, lockVersion ?? null, { status: "cancelled" });
  if (!row) return { error: "Someone else just changed this job. The board has been refreshed." };

  await refreshWorkOrderStatus(db, ctx.orgId, row.workOrderId);
  await logAudit(db, ctx, `Cancelled ${visit.number} visit`, { type: "visit", id: visitId });
  revalidateBoard(row.workOrderId);
  return { ok: true };
}

/**
 * Parks a job so it leaves the technician's queue without being closed.
 *
 * For work that is genuinely stuck — waiting on a part, on the customer, on
 * access. The visit keeps its technician, its date and its status; it simply
 * stops appearing on the phone. Cancelling would be wrong, because the job is
 * still going to happen and the time already logged against it still counts.
 */
export async function holdVisit(visitId: string, formData: FormData): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(visitId)) return;

  const visit = await loadVisit(db, ctx, visitId);
  if (!visit || !canHold(visit)) return;

  // A reason has to be chosen. Defaulting a blank to "other" would turn a
  // mis-submitted form into a job quietly taken off someone's queue.
  const reason = String(formData.get("reason") ?? "");
  if (!schema.visitHoldReason.enumValues.includes(reason as never)) return;
  const parsed = reason as VisitHoldReason;

  const row = await updateVisit(db, ctx, visitId, null, {
    heldAt: new Date(),
    holdReason: parsed,
    holdNote: String(formData.get("note") ?? "").slice(0, 500),
    heldByUserId: ctx.userId,
  });
  if (!row) return;

  await logAudit(db, ctx, `Put ${visit.number} on hold — ${HOLD_REASON_LABEL[parsed]}`, { type: "visit", id: visitId });
  revalidateBoard(row.workOrderId);
}

/** Puts a parked job back on the technician's queue. */
export async function releaseVisit(visitId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(visitId)) return;

  const visit = await loadVisit(db, ctx, visitId);
  if (!visit) return;

  const row = await updateVisit(db, ctx, visitId, null, {
    heldAt: null,
    holdReason: null,
    holdNote: "",
    heldByUserId: null,
  });
  if (!row) return;

  await logAudit(db, ctx, `Took ${visit.number} off hold`, { type: "visit", id: visitId });
  revalidateBoard(row.workOrderId);
}

// The no-JavaScript path. A plain <form action> has to return nothing, so these
// thin wrappers drop the result; the page re-renders from the revalidated data
// either way, which is what a form post without JavaScript expects.

export async function dispatchVisitForm(visitId: string, lockVersion: number): Promise<void> {
  await dispatchVisit(visitId, lockVersion);
}

export async function recallVisitForm(visitId: string, lockVersion: number): Promise<void> {
  await recallVisit(visitId, lockVersion);
}

export async function unassignVisitForm(visitId: string, lockVersion: number): Promise<void> {
  await unassignVisit(visitId, lockVersion);
}

export async function cancelVisitForm(visitId: string, lockVersion: number): Promise<void> {
  await cancelVisit(visitId, lockVersion);
}

/**
 * The drawer's assign form posts here. It takes the same route as a drag, so the
 * two cannot behave differently.
 */
export async function assignVisitForm(visitId: string, formData: FormData): Promise<void> {
  const technicianId = String(formData.get("technicianId") ?? "");
  const date = String(formData.get("date") ?? "");
  const time = String(formData.get("time") ?? "");
  const [hours, minutes] = time.split(":").map(Number);
  const startMinute = Number.isFinite(hours) && Number.isFinite(minutes) ? clampMinute(hours * 60 + minutes) : 480;
  const durationHours = Number(formData.get("durationHours") ?? 2);

  await scheduleVisit({
    visitId,
    technicianId,
    date,
    startMinute,
    durationMinutes: Number.isFinite(durationHours) ? Math.round(durationHours * 60) : undefined,
  });
}
