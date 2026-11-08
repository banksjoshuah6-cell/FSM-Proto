import type { VisitOutcome, VisitStatus, WorkOrderPriority, WorkOrderStatus } from "../../db/schema";
import { UNFINISHED_OUTCOMES } from "./visits";

// A work order's status is a roll-up of its visits, stored denormalized on the
// row so lists and filters stay one indexed query. It is recomputed from the
// visits every time any of them changes, never edited directly, so it cannot
// drift away from the truth.

export interface VisitRollupInput {
  status: VisitStatus;
  outcome: VisitOutcome | null;
}

const IN_PROGRESS: readonly VisitStatus[] = ["traveling", "on_site", "paused"];
const UPCOMING: readonly VisitStatus[] = ["scheduled", "dispatched", "accepted"];

/**
 * What the work order's status should be, given its visits.
 *
 * The order of these checks is the whole design: each answers "what does a
 * dispatcher need to do about this?", and the most urgent answer wins.
 */
export function rollUpWorkOrderStatus(visits: VisitRollupInput[]): WorkOrderStatus {
  if (visits.length === 0) return "new";

  // Someone is working it right now.
  if (visits.some((v) => IN_PROGRESS.includes(v.status))) return "in_progress";

  // Work is booked in.
  if (visits.some((v) => UPCOMING.includes(v.status))) return "scheduled";

  // A visit finished but the job did not: say why rather than calling it done.
  // This outranks "completed" on purpose — a technician who left needing a part
  // has completed their visit, not the customer's problem.
  if (visits.some((v) => v.status === "completed" && v.outcome === "parts_needed")) return "awaiting_parts";

  // Nothing booked and something still to do.
  if (visits.some((v) => v.status === "unassigned")) return "new";

  // Everything is finished one way or another. One real visit makes it complete;
  // only an entirely cancelled work order counts as cancelled.
  if (visits.some((v) => v.status === "completed")) return "completed";
  return "cancelled";
}

/** Did the last finished visit leave something outstanding? */
export function needsFollowUp(visits: VisitRollupInput[]): boolean {
  const finished = visits.filter((v) => v.status === "completed");
  if (!finished.length) return false;
  return finished.some((v) => v.outcome !== null && UNFINISHED_OUTCOMES.includes(v.outcome));
}

/**
 * Human-readable work order numbers start at WO-1001 rather than WO-1, so the
 * first one a customer ever sees does not look like a test record.
 */
export const WORK_ORDER_NUMBER_BASE = 1000;

export function formatWorkOrderNumber(seq: number): string {
  return `WO-${WORK_ORDER_NUMBER_BASE + seq}`;
}

export const WORK_ORDER_STATUS_LABEL: Record<WorkOrderStatus, string> = {
  new: "New",
  scheduled: "Scheduled",
  in_progress: "In progress",
  awaiting_parts: "Awaiting parts",
  completed: "Completed",
  cancelled: "Cancelled",
};

export type WorkOrderTone = "gray" | "blue" | "amber" | "green" | "red";

export const WORK_ORDER_STATUS_TONE: Record<WorkOrderStatus, WorkOrderTone> = {
  new: "gray",
  scheduled: "blue",
  in_progress: "green",
  awaiting_parts: "amber",
  completed: "green",
  cancelled: "red",
};

export const PRIORITY_LABEL: Record<WorkOrderPriority, string> = {
  emergency: "Emergency",
  urgent: "Urgent",
  standard: "Standard",
  scheduled: "Planned",
};

export const PRIORITY_TONE: Record<WorkOrderPriority, WorkOrderTone> = {
  emergency: "red",
  urgent: "amber",
  standard: "blue",
  scheduled: "gray",
};

/** Lower sorts first: the backlog is read top-down and the top must be the fire. */
export const PRIORITY_RANK: Record<WorkOrderPriority, number> = {
  emergency: 0,
  urgent: 1,
  standard: 2,
  scheduled: 3,
};

/** How long a visit for this kind of work usually takes, as a starting duration. */
export const DEFAULT_VISIT_MINUTES = 120;

export interface BacklogSortable {
  priority: WorkOrderPriority;
  promisedBy: Date | string | null;
  openedOn: string;
}

/**
 * Backlog order: emergencies first, then whatever is promised soonest, then
 * oldest. A job with no promise date sorts after one that has a deadline.
 */
export function compareBacklog(a: BacklogSortable, b: BacklogSortable): number {
  const byPriority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (byPriority !== 0) return byPriority;

  const at = a.promisedBy ? new Date(a.promisedBy).getTime() : Number.POSITIVE_INFINITY;
  const bt = b.promisedBy ? new Date(b.promisedBy).getTime() : Number.POSITIVE_INFINITY;
  if (at !== bt) return at - bt;

  return a.openedOn.localeCompare(b.openedOn);
}

/** Past its promise date and not finished yet. */
export function isOverdue(
  workOrder: { promisedBy: Date | string | null; status: WorkOrderStatus },
  now: Date,
): boolean {
  if (!workOrder.promisedBy) return false;
  if (workOrder.status === "completed" || workOrder.status === "cancelled") return false;
  return new Date(workOrder.promisedBy).getTime() < now.getTime();
}
