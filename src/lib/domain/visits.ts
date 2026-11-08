import type { VisitHoldReason, VisitOutcome, VisitStatus } from "../../db/schema";

// The one place that decides what a visit may do next.
//
// Both sides call these functions: the dispatch Server Actions and the sync
// endpoint that applies a technician's offline writes. That matters more than it
// looks — two implementations of "the same" rule is the most common source of
// sync drift, where a phone believes a job is on site and the server believes it
// was never accepted.

/** Who is asking. Dispatch owns the schedule; the technician owns what happened. */
export type VisitActor = "dispatcher" | "technician";

interface Transition {
  dispatcher: readonly VisitStatus[];
  technician: readonly VisitStatus[];
}

export const VISIT_TRANSITIONS: Record<VisitStatus, Transition> = {
  unassigned: { dispatcher: ["scheduled", "cancelled"], technician: [] },
  // A scheduled visit is workable by the technician, because today's board
  // reaches their phone without anyone pressing send. What they are allowed to
  // do with it and whether they can see it are separate questions: visibility
  // is decided by the date (see loadTechnicianDay), not by the status.
  scheduled: { dispatcher: ["dispatched", "unassigned", "cancelled"], technician: ["accepted", "traveling", "on_site"] },
  // "scheduled" from dispatched is a recall: dispatch pulls the job back before
  // the technician has accepted it.
  dispatched: { dispatcher: ["scheduled", "unassigned", "cancelled"], technician: ["accepted", "traveling", "on_site"] },
  accepted: { dispatcher: ["cancelled"], technician: ["traveling", "on_site"] },
  traveling: { dispatcher: ["cancelled"], technician: ["on_site", "paused"] },
  on_site: { dispatcher: [], technician: ["paused", "completed"] },
  paused: { dispatcher: ["cancelled"], technician: ["on_site", "completed"] },
  // Reopening a closed job is a dispatch decision, never a technician's: their
  // copy may simply be out of date, and silently reopening would lose the close.
  completed: { dispatcher: ["on_site"], technician: [] },
  cancelled: { dispatcher: [], technician: [] },
};

export const TERMINAL_STATUSES: readonly VisitStatus[] = ["completed", "cancelled"];

export function isTerminal(status: VisitStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/**
 * Is this move allowed for this actor?
 *
 * A move to the status something is already in is always allowed and does
 * nothing. That is deliberate: a queued offline status change can arrive twice,
 * or arrive after the server already got there, and rejecting it would turn a
 * duplicate into an error the technician has to deal with.
 */
export function canTransition(from: VisitStatus, to: VisitStatus, actor: VisitActor): boolean {
  if (from === to) return true;
  return VISIT_TRANSITIONS[from][actor].includes(to);
}

/** Which timestamp column a move to this status sets, if any. */
export type VisitStamp = "dispatchedAt" | "acceptedAt" | "travelStartedAt" | "arrivedAt" | "completedAt";

const STAMPS: Partial<Record<VisitStatus, VisitStamp>> = {
  dispatched: "dispatchedAt",
  accepted: "acceptedAt",
  traveling: "travelStartedAt",
  on_site: "arrivedAt",
  completed: "completedAt",
};

export function stampFor(status: VisitStatus): VisitStamp | null {
  return STAMPS[status] ?? null;
}

export interface TechnicianAction {
  to: VisitStatus;
  label: string;
}

const ACTION_LABELS: Partial<Record<VisitStatus, string>> = {
  accepted: "Accept job",
  traveling: "Start travel",
  on_site: "I've arrived",
  paused: "Pause",
  completed: "Complete job",
};

/**
 * The buttons to show a technician, in the order they would normally be used.
 * The field app renders exactly this and nothing else, so the app and the server
 * can never disagree about what is possible.
 */
export function nextTechnicianActions(status: VisitStatus): TechnicianAction[] {
  return VISIT_TRANSITIONS[status].technician.map((to) => ({ to, label: ACTION_LABELS[to] ?? to }));
}

/** The single action a technician would normally take next, for the "Next up" card. */
export function primaryTechnicianAction(status: VisitStatus): TechnicianAction | null {
  const order: VisitStatus[] = ["accepted", "traveling", "on_site", "completed"];
  const allowed = VISIT_TRANSITIONS[status].technician;
  const next = order.find((s) => allowed.includes(s));
  return next ? { to: next, label: ACTION_LABELS[next] ?? next } : null;
}

export const VISIT_STATUS_LABEL: Record<VisitStatus, string> = {
  unassigned: "Unassigned",
  scheduled: "Scheduled",
  dispatched: "Dispatched",
  accepted: "Accepted",
  traveling: "On the way",
  on_site: "On site",
  paused: "Paused",
  completed: "Completed",
  cancelled: "Cancelled",
};

export type VisitTone = "gray" | "blue" | "amber" | "green" | "red";

export const VISIT_STATUS_TONE: Record<VisitStatus, VisitTone> = {
  unassigned: "gray",
  scheduled: "blue",
  dispatched: "amber",
  accepted: "amber",
  traveling: "amber",
  on_site: "green",
  paused: "amber",
  completed: "green",
  cancelled: "red",
};

export const VISIT_OUTCOME_LABEL: Record<VisitOutcome, string> = {
  resolved: "Resolved",
  follow_up_needed: "Follow-up needed",
  parts_needed: "Parts needed",
  no_access: "Couldn't get access",
  customer_declined: "Customer declined the work",
};

/** Outcomes that mean the work order is not finished, whatever this visit says. */
export const UNFINISHED_OUTCOMES: readonly VisitOutcome[] = ["follow_up_needed", "parts_needed", "no_access"];

/**
 * Is this visit past the date its work order was promised by, and still open?
 *
 * Deliberately separate from isOverdue() in work-orders.ts: that one judges a
 * work order by its roll-up status, while a card on the board is late or not
 * according to whether that visit has finished.
 */
export function isVisitOverdue(visit: { promisedBy: Date | string | null; status: VisitStatus }, now: Date): boolean {
  if (!visit.promisedBy) return false;
  if (isTerminal(visit.status)) return false;
  return new Date(visit.promisedBy).getTime() < now.getTime();
}

/**
 * Can the technician see this job on their phone right now?
 *
 * The one place that answers it, so the field app's query and the board's
 * indicator cannot drift apart and leave a dispatcher believing a job was
 * delivered when it was not.
 *
 * Today's work is visible the moment it is on the board — there is no send
 * step. A future day is dispatch's own business until that morning. Work left
 * unfinished from an earlier day stays visible until it is closed out.
 */
export function isOnTechniciansPhone(
  visit: { technicianId: string | null; scheduledDate: string | null; status: VisitStatus; heldAt?: Date | string | null },
  today: string,
): boolean {
  if (!visit.technicianId || !visit.scheduledDate) return false;
  if (visit.status === "unassigned" || visit.status === "cancelled") return false;
  // A parked job is still open and still somebody's, it just cannot move yet.
  // Checked before the date so a hold works on today's work too, which is the
  // case dispatch actually needs.
  if (visit.heldAt) return false;
  if (visit.scheduledDate === today) return true;
  if (visit.scheduledDate > today) return false;
  // Anything from an earlier day that was never finished stays on the queue
  // until it is completed. Nothing drops off at midnight.
  return !isTerminal(visit.status);
}

export function isHeld(visit: { heldAt?: Date | string | null }): boolean {
  return Boolean(visit.heldAt);
}

/**
 * Can this job be parked?
 *
 * Only work that is still open. Holding a finished job would mean nothing, and
 * holding a cancelled one would imply it might come back.
 */
export function canHold(visit: { status: VisitStatus; heldAt?: Date | string | null }): boolean {
  return !isTerminal(visit.status) && !isHeld(visit);
}

export const HOLD_REASON_LABEL: Record<VisitHoldReason, string> = {
  awaiting_parts: "Waiting on parts",
  awaiting_customer: "Waiting on the customer",
  awaiting_access: "Can't get access",
  awaiting_schedule: "Waiting to be rebooked",
  other: "On hold",
};

export const HOLD_REASONS: VisitHoldReason[] = [
  "awaiting_parts",
  "awaiting_customer",
  "awaiting_access",
  "awaiting_schedule",
  "other",
];

/** A visit that is scheduled onto the board needs both a technician and a time. */
export function isScheduled(visit: { technicianId: string | null; scheduledDate: string | null; startMinute: number | null }): boolean {
  return visit.technicianId !== null && visit.scheduledDate !== null && visit.startMinute !== null;
}
