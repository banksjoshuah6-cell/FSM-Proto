import { describe, expect, it } from "vitest";
import type { VisitOutcome, VisitStatus } from "../../db/schema";
import {
  canHold,
  canTransition,
  isHeld,
  isOnTechniciansPhone,
  isScheduled,
  isTerminal,
  nextTechnicianActions,
  primaryTechnicianAction,
  stampFor,
  VISIT_STATUS_LABEL,
  VISIT_STATUS_TONE,
} from "./visits";
import {
  compareBacklog,
  formatWorkOrderNumber,
  isOverdue,
  needsFollowUp,
  PRIORITY_LABEL,
  PRIORITY_RANK,
  rollUpWorkOrderStatus,
  WORK_ORDER_STATUS_LABEL,
  WORK_ORDER_STATUS_TONE,
} from "./work-orders";

const ALL_VISIT_STATUSES: VisitStatus[] = [
  "unassigned",
  "scheduled",
  "dispatched",
  "accepted",
  "traveling",
  "on_site",
  "paused",
  "completed",
  "cancelled",
];

describe("visits: transitions", () => {
  // The full 9x9 matrix per actor, written out rather than derived, so that
  // adding a status or moving an arrow fails here loudly instead of quietly
  // allowing something nobody intended.
  const DISPATCHER: Record<VisitStatus, VisitStatus[]> = {
    unassigned: ["scheduled", "cancelled"],
    scheduled: ["dispatched", "unassigned", "cancelled"],
    dispatched: ["scheduled", "unassigned", "cancelled"],
    accepted: ["cancelled"],
    traveling: ["cancelled"],
    on_site: [],
    paused: ["cancelled"],
    completed: ["on_site"],
    cancelled: [],
  };
  const TECHNICIAN: Record<VisitStatus, VisitStatus[]> = {
    unassigned: [],
    // Workable: today's board reaches the phone without anyone pressing send,
    // so a technician can pick up a job that was merely scheduled.
    scheduled: ["accepted", "traveling", "on_site"],
    dispatched: ["accepted", "traveling", "on_site"],
    accepted: ["traveling", "on_site"],
    traveling: ["on_site", "paused"],
    on_site: ["paused", "completed"],
    paused: ["on_site", "completed"],
    completed: [],
    cancelled: [],
  };

  it("allows exactly the dispatcher moves in the table, and no others", () => {
    for (const from of ALL_VISIT_STATUSES) {
      for (const to of ALL_VISIT_STATUSES) {
        if (from === to) continue;
        expect(canTransition(from, to, "dispatcher"), `dispatcher ${from} -> ${to}`).toBe(DISPATCHER[from].includes(to));
      }
    }
  });

  it("allows exactly the technician moves in the table, and no others", () => {
    for (const from of ALL_VISIT_STATUSES) {
      for (const to of ALL_VISIT_STATUSES) {
        if (from === to) continue;
        expect(canTransition(from, to, "technician"), `technician ${from} -> ${to}`).toBe(TECHNICIAN[from].includes(to));
      }
    }
  });

  it("never lets a technician cancel, schedule, or unassign", () => {
    // A status repeating itself is a no-op rather than a move, so it is excluded
    // here and covered by its own test below.
    for (const from of ALL_VISIT_STATUSES) {
      for (const to of ["cancelled", "scheduled", "unassigned"] as VisitStatus[]) {
        if (from === to) continue;
        expect(canTransition(from, to, "technician"), `${from} -> ${to}`).toBe(false);
      }
    }
  });

  it("never lets a dispatcher record arrival or completion for somebody else", () => {
    for (const from of ALL_VISIT_STATUSES) {
      // The one exception is the deliberate reopen of a closed job.
      if (from === "completed") continue;
      for (const to of ["on_site", "completed", "accepted", "traveling"] as VisitStatus[]) {
        if (from === to) continue;
        expect(canTransition(from, to, "dispatcher"), `${from} -> ${to}`).toBe(false);
      }
    }
  });

  it("treats a repeat of the current status as a harmless no-op for either actor", () => {
    // A queued offline write can arrive twice, or arrive after the server is
    // already there. Rejecting it would turn a duplicate into an error someone
    // has to deal with in the field.
    for (const from of ALL_VISIT_STATUSES) {
      expect(canTransition(from, from, "technician"), from).toBe(true);
      expect(canTransition(from, from, "dispatcher"), from).toBe(true);
    }
  });

  it("refuses to let a technician reopen a job dispatch already closed", () => {
    expect(canTransition("completed", "on_site", "technician")).toBe(false);
    expect(canTransition("completed", "paused", "technician")).toBe(false);
    expect(canTransition("completed", "on_site", "dispatcher")).toBe(true);
  });

  it("makes cancelled a dead end for everyone", () => {
    for (const to of ALL_VISIT_STATUSES) {
      if (to === "cancelled") continue;
      expect(canTransition("cancelled", to, "dispatcher"), to).toBe(false);
      expect(canTransition("cancelled", to, "technician"), to).toBe(false);
    }
  });

  it("knows which statuses are terminal", () => {
    expect(isTerminal("completed")).toBe(true);
    expect(isTerminal("cancelled")).toBe(true);
    expect(isTerminal("on_site")).toBe(false);
    expect(isTerminal("unassigned")).toBe(false);
  });
});

describe("visits: timestamps", () => {
  it("maps each status that records a moment to exactly one column", () => {
    expect(stampFor("dispatched")).toBe("dispatchedAt");
    expect(stampFor("accepted")).toBe("acceptedAt");
    expect(stampFor("traveling")).toBe("travelStartedAt");
    expect(stampFor("on_site")).toBe("arrivedAt");
    expect(stampFor("completed")).toBe("completedAt");
  });

  it("records no moment for statuses that are not events", () => {
    expect(stampFor("unassigned")).toBeNull();
    expect(stampFor("scheduled")).toBeNull();
    expect(stampFor("paused")).toBeNull();
    expect(stampFor("cancelled")).toBeNull();
  });

  it("never maps two statuses to the same column", () => {
    const stamps = ALL_VISIT_STATUSES.map(stampFor).filter((s) => s !== null);
    expect(new Set(stamps).size).toBe(stamps.length);
  });
});

describe("visits: technician actions", () => {
  it("offers only moves the technician is actually allowed to make", () => {
    for (const from of ALL_VISIT_STATUSES) {
      for (const action of nextTechnicianActions(from)) {
        expect(canTransition(from, action.to, "technician"), `${from} -> ${action.to}`).toBe(true);
      }
    }
  });

  it("walks a job through accept, travel, arrive, complete", () => {
    expect(primaryTechnicianAction("dispatched")?.to).toBe("accepted");
    expect(primaryTechnicianAction("accepted")?.to).toBe("traveling");
    expect(primaryTechnicianAction("traveling")?.to).toBe("on_site");
    expect(primaryTechnicianAction("on_site")?.to).toBe("completed");
    expect(primaryTechnicianAction("paused")?.to).toBe("on_site");
  });

  it("offers nothing on a job the technician cannot touch", () => {
    expect(nextTechnicianActions("unassigned")).toEqual([]);
    expect(nextTechnicianActions("completed")).toEqual([]);
    expect(nextTechnicianActions("cancelled")).toEqual([]);
    expect(primaryTechnicianAction("completed")).toBeNull();
    expect(primaryTechnicianAction("cancelled")).toBeNull();
  });

  it("lets a technician start a job that was only scheduled, never sent", () => {
    // Today's schedule reaches the phone on its own, so the first thing a
    // technician does to a job is often accept one in this state.
    expect(primaryTechnicianAction("scheduled")?.to).toBe("accepted");
    expect(canTransition("scheduled", "on_site", "technician")).toBe(true);
  });

  it("gives every offered action a label a person would recognise", () => {
    for (const from of ALL_VISIT_STATUSES) {
      for (const action of nextTechnicianActions(from)) {
        expect(action.label, `${from} -> ${action.to}`).not.toBe(action.to);
      }
    }
  });

  it("knows a visit is only on the board once it has a technician and a time", () => {
    expect(isScheduled({ technicianId: "t", scheduledDate: "2026-11-03", startMinute: 480 })).toBe(true);
    expect(isScheduled({ technicianId: null, scheduledDate: "2026-11-03", startMinute: 480 })).toBe(false);
    expect(isScheduled({ technicianId: "t", scheduledDate: null, startMinute: 480 })).toBe(false);
    expect(isScheduled({ technicianId: "t", scheduledDate: "2026-11-03", startMinute: null })).toBe(false);
  });

  it("covers every status in the labels and tones", () => {
    for (const s of ALL_VISIT_STATUSES) {
      expect(VISIT_STATUS_LABEL[s], s).toBeTruthy();
      expect(VISIT_STATUS_TONE[s], s).toBeTruthy();
    }
  });
});

describe("visits: what reaches the technician's phone", () => {
  const today = "2026-11-04";
  const base = { technicianId: "t1", scheduledDate: today, status: "scheduled" as VisitStatus };

  it("shows today's work the moment it is on the board, with no send step", () => {
    expect(isOnTechniciansPhone(base, today)).toBe(true);
    expect(isOnTechniciansPhone({ ...base, status: "dispatched" }, today)).toBe(true);
  });

  it("keeps tomorrow's work off the phone while dispatch is still moving it around", () => {
    expect(isOnTechniciansPhone({ ...base, scheduledDate: "2026-11-05" }, today)).toBe(false);
    // Even if somebody pressed send early: the date decides, not the status.
    expect(isOnTechniciansPhone({ ...base, scheduledDate: "2026-11-05", status: "dispatched" }, today)).toBe(false);
  });

  it("carries an unfinished job over from an earlier day rather than losing it", () => {
    // A technician who forgot to close a job at six o'clock has to be able to
    // close it, or the office never gets paid for the work.
    expect(isOnTechniciansPhone({ ...base, scheduledDate: "2026-11-03", status: "on_site" }, today)).toBe(true);
    expect(isOnTechniciansPhone({ ...base, scheduledDate: "2026-11-03", status: "paused" }, today)).toBe(true);
  });

  it("drops a finished job from an earlier day", () => {
    expect(isOnTechniciansPhone({ ...base, scheduledDate: "2026-11-03", status: "completed" }, today)).toBe(false);
  });

  it("still shows a job completed today, so the write-up can be finished", () => {
    expect(isOnTechniciansPhone({ ...base, status: "completed" }, today)).toBe(true);
  });

  it("never shows work that is nobody's, undated, or called off", () => {
    expect(isOnTechniciansPhone({ ...base, technicianId: null }, today)).toBe(false);
    expect(isOnTechniciansPhone({ ...base, scheduledDate: null }, today)).toBe(false);
    expect(isOnTechniciansPhone({ ...base, status: "unassigned" }, today)).toBe(false);
    expect(isOnTechniciansPhone({ ...base, status: "cancelled" }, today)).toBe(false);
  });

  it("takes a parked job off the queue without closing it", () => {
    // The whole point: the work still has to happen, the time already logged
    // still counts, it just cannot move yet. Cancelling would say otherwise.
    expect(isOnTechniciansPhone({ ...base, heldAt: new Date() }, today)).toBe(false);
    expect(isHeld({ ...base, heldAt: new Date() })).toBe(true);
    expect(isHeld({ ...base, heldAt: null })).toBe(false);
  });

  it("parks today's work too, which is the case dispatch actually needs", () => {
    expect(isOnTechniciansPhone({ ...base, scheduledDate: today, heldAt: new Date() }, today)).toBe(false);
  });

  it("parks a carried-over job as well, so it stops nagging every morning", () => {
    const old = { ...base, scheduledDate: "2026-11-01", status: "paused" as VisitStatus };
    expect(isOnTechniciansPhone(old, today)).toBe(true);
    expect(isOnTechniciansPhone({ ...old, heldAt: new Date() }, today)).toBe(false);
  });

  it("puts a released job straight back on the queue", () => {
    expect(isOnTechniciansPhone({ ...base, heldAt: null }, today)).toBe(true);
  });

  it("only offers a hold on work that is still open", () => {
    expect(canHold({ status: "accepted" })).toBe(true);
    expect(canHold({ status: "paused" })).toBe(true);
    // Nothing to park: it is done, or it is off.
    expect(canHold({ status: "completed" })).toBe(false);
    expect(canHold({ status: "cancelled" })).toBe(false);
    // Already parked.
    expect(canHold({ status: "accepted", heldAt: new Date() })).toBe(false);
  });

  it("only shows jobs the technician can actually do something with", () => {
    // Anything visible and not finished must offer at least one action,
    // otherwise it is a dead end on their screen.
    for (const status of ALL_VISIT_STATUSES) {
      if (!isOnTechniciansPhone({ ...base, status }, today)) continue;
      if (isTerminal(status)) continue;
      expect(nextTechnicianActions(status).length, status).toBeGreaterThan(0);
    }
  });

});

const v = (status: VisitStatus, outcome: VisitOutcome | null = null) => ({ status, outcome });

describe("work orders: status roll-up", () => {
  it("is new with no visits at all", () => {
    expect(rollUpWorkOrderStatus([])).toBe("new");
  });

  it("is new while every visit is still in the backlog", () => {
    expect(rollUpWorkOrderStatus([v("unassigned"), v("unassigned")])).toBe("new");
  });

  it("is scheduled once any visit is booked, dispatched, or accepted", () => {
    expect(rollUpWorkOrderStatus([v("unassigned"), v("scheduled")])).toBe("scheduled");
    expect(rollUpWorkOrderStatus([v("dispatched")])).toBe("scheduled");
    expect(rollUpWorkOrderStatus([v("accepted")])).toBe("scheduled");
  });

  it("is in progress once someone is travelling, on site, or paused", () => {
    expect(rollUpWorkOrderStatus([v("scheduled"), v("traveling")])).toBe("in_progress");
    expect(rollUpWorkOrderStatus([v("on_site")])).toBe("in_progress");
    expect(rollUpWorkOrderStatus([v("paused")])).toBe("in_progress");
  });

  it("prefers in progress over scheduled when both apply", () => {
    expect(rollUpWorkOrderStatus([v("scheduled"), v("on_site"), v("unassigned")])).toBe("in_progress");
  });

  it("is awaiting parts when a visit finished needing one and nothing is booked", () => {
    // The technician completed their visit; the customer's problem is not fixed.
    expect(rollUpWorkOrderStatus([v("completed", "parts_needed")])).toBe("awaiting_parts");
    expect(rollUpWorkOrderStatus([v("completed", "parts_needed"), v("unassigned")])).toBe("awaiting_parts");
  });

  it("stops saying awaiting parts once the return visit is booked", () => {
    expect(rollUpWorkOrderStatus([v("completed", "parts_needed"), v("scheduled")])).toBe("scheduled");
  });

  it("is completed when every visit is finished", () => {
    expect(rollUpWorkOrderStatus([v("completed", "resolved")])).toBe("completed");
    expect(rollUpWorkOrderStatus([v("completed", "resolved"), v("completed", "resolved")])).toBe("completed");
  });

  it("is completed, not cancelled, when real work happened and a spare visit was cancelled", () => {
    expect(rollUpWorkOrderStatus([v("completed", "resolved"), v("cancelled")])).toBe("completed");
    expect(rollUpWorkOrderStatus([v("cancelled"), v("completed", "resolved")])).toBe("completed");
  });

  it("is cancelled only when nothing was ever done", () => {
    expect(rollUpWorkOrderStatus([v("cancelled")])).toBe("cancelled");
    expect(rollUpWorkOrderStatus([v("cancelled"), v("cancelled")])).toBe("cancelled");
  });

  it("flags follow-up for outcomes that leave something outstanding", () => {
    expect(needsFollowUp([v("completed", "parts_needed")])).toBe(true);
    expect(needsFollowUp([v("completed", "no_access")])).toBe(true);
    expect(needsFollowUp([v("completed", "follow_up_needed")])).toBe(true);
    expect(needsFollowUp([v("completed", "resolved")])).toBe(false);
    expect(needsFollowUp([v("completed", "customer_declined")])).toBe(false);
    expect(needsFollowUp([v("on_site")])).toBe(false);
  });
});

describe("work orders: numbering and ordering", () => {
  it("starts human-readable numbers at WO-1001", () => {
    expect(formatWorkOrderNumber(1)).toBe("WO-1001");
    expect(formatWorkOrderNumber(42)).toBe("WO-1042");
  });

  it("puts emergencies at the top of the backlog", () => {
    const rows = [
      { priority: "standard" as const, promisedBy: null, openedOn: "2026-01-01" },
      { priority: "emergency" as const, promisedBy: null, openedOn: "2026-06-01" },
      { priority: "urgent" as const, promisedBy: null, openedOn: "2026-03-01" },
    ];
    expect([...rows].sort(compareBacklog).map((r) => r.priority)).toEqual(["emergency", "urgent", "standard"]);
  });

  it("orders equal priorities by the soonest promise, then the oldest job", () => {
    const soon = { priority: "standard" as const, promisedBy: "2026-02-01T00:00:00Z", openedOn: "2026-01-20" };
    const later = { priority: "standard" as const, promisedBy: "2026-03-01T00:00:00Z", openedOn: "2026-01-01" };
    const unpromised = { priority: "standard" as const, promisedBy: null, openedOn: "2025-01-01" };
    // A deadline beats being old: the unpromised job sorts last even though it
    // is by far the oldest.
    expect([unpromised, later, soon].sort(compareBacklog)).toEqual([soon, later, unpromised]);
  });

  it("calls a job overdue only while it is still open", () => {
    const now = new Date("2026-11-03T12:00:00Z");
    expect(isOverdue({ promisedBy: "2026-11-01T00:00:00Z", status: "scheduled" }, now)).toBe(true);
    expect(isOverdue({ promisedBy: "2026-12-01T00:00:00Z", status: "scheduled" }, now)).toBe(false);
    expect(isOverdue({ promisedBy: "2026-11-01T00:00:00Z", status: "completed" }, now)).toBe(false);
    expect(isOverdue({ promisedBy: "2026-11-01T00:00:00Z", status: "cancelled" }, now)).toBe(false);
    expect(isOverdue({ promisedBy: null, status: "new" }, now)).toBe(false);
  });

  it("covers every status and priority in the labels", () => {
    for (const s of ["new", "scheduled", "in_progress", "awaiting_parts", "completed", "cancelled"] as const) {
      expect(WORK_ORDER_STATUS_LABEL[s], s).toBeTruthy();
      expect(WORK_ORDER_STATUS_TONE[s], s).toBeTruthy();
    }
    for (const p of ["emergency", "urgent", "standard", "scheduled"] as const) {
      expect(PRIORITY_LABEL[p], p).toBeTruthy();
      expect(PRIORITY_RANK[p], p).toBeGreaterThanOrEqual(0);
    }
  });
});
