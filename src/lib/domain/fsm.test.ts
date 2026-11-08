import { describe, expect, it } from "vitest";
import type { Role } from "../../db/schema";
import { can, hasSurface, landingFor, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_ORDER, type Surface } from "./roles";
import {
  BOARD_MAX_MINUTE,
  BOARD_MIN_MINUTE,
  boardWindow,
  bookedMinutes,
  formatDuration,
  layoutLanes,
  loadPct,
  loadTone,
  minutesToLabel,
  minutesToTimeInput,
  nextFreeMinute,
  overlappingIndexes,
  overlaps,
  snapMinutes,
  timeInputToMinutes,
  type Slot,
} from "./schedule";

const ALL_ROLES: Role[] = ["owner", "admin", "manager", "viewer", "technician"];

describe("roles: rank", () => {
  // The full 5x5 matrix, written out rather than computed, so that renumbering
  // ROLE_RANK can never quietly widen anyone's permissions. Rows are the role
  // somebody has; columns are the minimum an action demands.
  //                     owner  admin  manager viewer technician
  const EXPECTED: Record<Role, Record<Role, boolean>> = {
    owner:      { owner: true,  admin: true,  manager: true,  viewer: true,  technician: true },
    admin:      { owner: false, admin: true,  manager: true,  viewer: true,  technician: true },
    manager:    { owner: false, admin: false, manager: true,  viewer: true,  technician: true },
    viewer:     { owner: false, admin: false, manager: false, viewer: true,  technician: true },
    technician: { owner: false, admin: false, manager: false, viewer: false, technician: true },
  };

  it("matches the pinned matrix for every role and every minimum", () => {
    for (const role of ALL_ROLES) {
      for (const minimum of ALL_ROLES) {
        expect(can(role, minimum), `can(${role}, ${minimum})`).toBe(EXPECTED[role][minimum]);
      }
    }
  });

  it("leaves the four original roles behaving exactly as they did before technicians existed", () => {
    // These are the only comparisons the app made before the FSM work, and the
    // ones every existing authorize() call depends on.
    expect(can("owner", "admin")).toBe(true);
    expect(can("admin", "admin")).toBe(true);
    expect(can("manager", "admin")).toBe(false);
    expect(can("viewer", "admin")).toBe(false);
    expect(can("owner", "manager")).toBe(true);
    expect(can("admin", "manager")).toBe(true);
    expect(can("manager", "manager")).toBe(true);
    expect(can("viewer", "manager")).toBe(false);
  });

  it("ranks a technician below a viewer, so office actions reject them without any new checks", () => {
    expect(can("technician", "viewer")).toBe(false);
    expect(can("technician", "manager")).toBe(false);
    expect(can("technician", "admin")).toBe(false);
    expect(can("technician", "owner")).toBe(false);
  });
});

describe("roles: surface", () => {
  it("lets the three office roles into both apps", () => {
    for (const role of ["owner", "admin", "manager"] as Role[]) {
      expect(hasSurface(role, "office"), role).toBe(true);
      expect(hasSurface(role, "field"), role).toBe(true);
    }
  });

  it("keeps a viewer out of the field app and a technician out of the office app", () => {
    expect(hasSurface("viewer", "office")).toBe(true);
    expect(hasSurface("viewer", "field")).toBe(false);
    expect(hasSurface("technician", "field")).toBe(true);
    expect(hasSurface("technician", "office")).toBe(false);
  });

  it("gives every role at least one surface, so nobody can sign in to nothing", () => {
    const surfaces: Surface[] = ["office", "field"];
    for (const role of ALL_ROLES) {
      expect(surfaces.some((s) => hasSurface(role, s)), role).toBe(true);
    }
  });

  it("sends each role to a landing page it is actually allowed to open", () => {
    expect(landingFor("owner")).toBe("/dashboard");
    expect(landingFor("admin")).toBe("/dashboard");
    expect(landingFor("manager")).toBe("/dashboard");
    expect(landingFor("viewer")).toBe("/dashboard");
    expect(landingFor("technician")).toBe("/field");
    for (const role of ALL_ROLES) {
      const expected = landingFor(role) === "/field" ? "field" : "office";
      expect(hasSurface(role, expected), role).toBe(true);
    }
  });
});

describe("roles: tables are exhaustive", () => {
  // Record<Role, ...> makes TypeScript catch a missing entry, but only for the
  // tables typed that way. These assertions catch the ones that are arrays, and
  // fail loudly the moment member_role gains a value.
  it("covers every role in the labels, descriptions, and display order", () => {
    for (const role of ALL_ROLES) {
      expect(ROLE_LABELS[role], role).toBeTruthy();
      expect(ROLE_DESCRIPTIONS[role], role).toBeTruthy();
      expect(ROLE_ORDER, role).toContain(role);
    }
    expect(ROLE_ORDER).toHaveLength(ALL_ROLES.length);
  });

  it("orders roles from most to least powerful", () => {
    for (let i = 1; i < ROLE_ORDER.length; i++) {
      expect(can(ROLE_ORDER[i - 1], ROLE_ORDER[i]), `${ROLE_ORDER[i - 1]} >= ${ROLE_ORDER[i]}`).toBe(true);
      expect(can(ROLE_ORDER[i], ROLE_ORDER[i - 1]), `${ROLE_ORDER[i]} < ${ROLE_ORDER[i - 1]}`).toBe(false);
    }
  });
});

// --- scheduling arithmetic --------------------------------------------------

const slot = (startMinute: number, durationMinutes: number): Slot => ({ startMinute, durationMinutes });

describe("schedule: time formatting", () => {
  it("snaps to the nearest quarter hour and stays inside the day", () => {
    expect(snapMinutes(437)).toBe(435);
    expect(snapMinutes(443)).toBe(450);
    expect(snapMinutes(0)).toBe(0);
    expect(snapMinutes(600)).toBe(600);
    // 1439 would round up to 1440, which is the next day, so it clamps back.
    expect(snapMinutes(1439)).toBe(1439);
    expect(snapMinutes(437, 30)).toBe(450);
    expect(snapMinutes(437, 5)).toBe(435);
  });

  it("clamps out-of-range minutes rather than wrapping to another day", () => {
    expect(snapMinutes(-30)).toBe(0);
    expect(snapMinutes(-1)).toBe(0);
    expect(snapMinutes(99_999)).toBe(1439);
    expect(snapMinutes(Number.NaN)).toBe(0);
  });

  it("formats minutes for a time input", () => {
    expect(minutesToTimeInput(0)).toBe("00:00");
    expect(minutesToTimeInput(420)).toBe("07:00");
    expect(minutesToTimeInput(435)).toBe("07:15");
    expect(minutesToTimeInput(1020)).toBe("17:00");
  });

  it("reads a time input, rejecting nonsense", () => {
    expect(timeInputToMinutes("07:00")).toBe(420);
    expect(timeInputToMinutes("7:05")).toBe(425);
    expect(timeInputToMinutes("23:59")).toBe(1439);
    expect(timeInputToMinutes("")).toBeNull();
    expect(timeInputToMinutes("24:00")).toBeNull();
    expect(timeInputToMinutes("07:60")).toBeNull();
    expect(timeInputToMinutes("noon")).toBeNull();
  });

  it("round-trips every quarter hour through the time input", () => {
    for (let m = 0; m < 1440; m += 15) expect(timeInputToMinutes(minutesToTimeInput(m))).toBe(m);
  });

  it("labels times the way people read them", () => {
    expect(minutesToLabel(0)).toBe("12:00 AM");
    expect(minutesToLabel(435)).toBe("7:15 AM");
    expect(minutesToLabel(720)).toBe("12:00 PM");
    expect(minutesToLabel(750)).toBe("12:30 PM");
    expect(minutesToLabel(1439)).toBe("11:59 PM");
  });

  it("formats durations", () => {
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(60)).toBe("1h");
    expect(formatDuration(90)).toBe("1h 30m");
    expect(formatDuration(240)).toBe("4h");
    expect(formatDuration(0)).toBe("0m");
  });
});

describe("schedule: overlap", () => {
  it("treats touching edges as back to back, not double-booked", () => {
    expect(overlaps(slot(540, 60), slot(600, 60))).toBe(false);
    expect(overlaps(slot(600, 60), slot(540, 60))).toBe(false);
  });

  it("detects partial, contained, and identical overlaps", () => {
    expect(overlaps(slot(540, 120), slot(600, 60))).toBe(true); // partial
    expect(overlaps(slot(540, 240), slot(600, 30))).toBe(true); // contained
    expect(overlaps(slot(540, 60), slot(540, 60))).toBe(true); // identical
    expect(overlaps(slot(540, 60), slot(700, 60))).toBe(false); // apart
  });

  it("reports which visits collide", () => {
    const slots = [slot(540, 120), slot(600, 60), slot(800, 60)];
    expect([...overlappingIndexes(slots)].sort()).toEqual([0, 1]);
    expect(overlappingIndexes([slot(540, 60)]).size).toBe(0);
  });
});

describe("schedule: lane layout", () => {
  it("puts non-overlapping visits all in one lane", () => {
    const { lanes, laneCount } = layoutLanes([slot(540, 60), slot(600, 60), slot(660, 60)]);
    expect(lanes).toEqual([0, 0, 0]);
    expect(laneCount).toBe(1);
  });

  it("stacks two overlapping visits", () => {
    const { lanes, laneCount } = layoutLanes([slot(540, 120), slot(600, 120)]);
    expect(lanes).toEqual([0, 1]);
    expect(laneCount).toBe(2);
  });

  it("stacks a three-way overlap", () => {
    const { laneCount } = layoutLanes([slot(540, 180), slot(560, 180), slot(580, 180)]);
    expect(laneCount).toBe(3);
  });

  it("reuses a freed lane in a staircase, rather than adding a third", () => {
    // A 9-11, B 10-12, C 11-13: C starts exactly when A ends, so it takes A's lane.
    const { lanes, laneCount } = layoutLanes([slot(540, 120), slot(600, 120), slot(660, 120)]);
    expect(lanes).toEqual([0, 1, 0]);
    expect(laneCount).toBe(2);
  });

  it("gives a lane back in input order even when input is not sorted by start", () => {
    const { lanes } = layoutLanes([slot(660, 120), slot(540, 120), slot(600, 120)]);
    // Same three visits as the staircase, listed C, A, B.
    expect(lanes).toEqual([0, 0, 1]);
  });

  it("always reports at least one lane, even with no visits", () => {
    expect(layoutLanes([]).laneCount).toBe(1);
  });
});

describe("schedule: board window", () => {
  const shift = { shiftStartMinute: 420, shiftEndMinute: 1020 };

  it("pads the shift by half an hour and rounds out to whole hours", () => {
    const w = boardWindow([shift], []);
    expect(w.startMinute).toBe(360); // 06:00
    expect(w.endMinute).toBe(1080); // 18:00
    expect(w.startMinute % 60).toBe(0);
    expect(w.endMinute % 60).toBe(0);
  });

  it("widens for a visit outside the shift", () => {
    const w = boardWindow([shift], [slot(300, 60)]); // 05:00-06:00
    expect(w.startMinute).toBeLessThanOrEqual(300);
  });

  it("clamps a middle-of-the-night emergency instead of drawing 24 hours", () => {
    const w = boardWindow([shift], [slot(60, 60), slot(1380, 60)]);
    expect(w.startMinute).toBeGreaterThanOrEqual(BOARD_MIN_MINUTE);
    expect(w.endMinute).toBeLessThanOrEqual(BOARD_MAX_MINUTE);
  });

  it("falls back to a working day when there are no technicians and no visits", () => {
    expect(boardWindow([], [])).toEqual({ startMinute: 420, endMinute: 1020 });
  });

  it("spans every technician's shift", () => {
    const w = boardWindow([{ shiftStartMinute: 360, shiftEndMinute: 840 }, { shiftStartMinute: 780, shiftEndMinute: 1200 }], []);
    expect(w.startMinute).toBeLessThanOrEqual(360);
    expect(w.endMinute).toBeGreaterThanOrEqual(1200);
  });
});

describe("schedule: next free minute", () => {
  const shift = { shiftStartMinute: 420, shiftEndMinute: 1020 };

  it("starts at the shift start on an empty day", () => {
    expect(nextFreeMinute([], shift, 120)).toBe(420);
  });

  it("goes after the last job on a packed morning", () => {
    expect(nextFreeMinute([slot(420, 120), slot(540, 120)], shift, 120)).toBe(660);
  });

  it("uses a gap in the middle when the job fits", () => {
    // 07:00-08:00 booked, then 11:00-12:00. A 2h job fits in the 08:00 gap.
    expect(nextFreeMinute([slot(420, 60), slot(660, 60)], shift, 120)).toBe(480);
  });

  it("skips a gap that is too small", () => {
    // 07:00-08:00 then 08:30-09:30: the 30-minute gap cannot hold 2 hours.
    expect(nextFreeMinute([slot(420, 60), slot(510, 60)], shift, 120)).toBe(570);
  });

  it("ignores the order visits arrive in", () => {
    const sorted = nextFreeMinute([slot(420, 60), slot(660, 60)], shift, 120);
    const shuffled = nextFreeMinute([slot(660, 60), slot(420, 60)], shift, 120);
    expect(shuffled).toBe(sorted);
  });
});

describe("schedule: load", () => {
  it("sums booked minutes, ignoring negatives", () => {
    expect(bookedMinutes([slot(420, 120), slot(600, 60)])).toBe(180);
    expect(bookedMinutes([])).toBe(0);
  });

  it("reports load as a whole percentage of capacity", () => {
    expect(loadPct(240, 480)).toBe(50);
    expect(loadPct(480, 480)).toBe(100);
    expect(loadPct(600, 480)).toBe(125);
    expect(loadPct(100, 0)).toBe(0);
  });

  it("bands load at exactly 85 and 100", () => {
    expect(loadTone(84)).toBe("green");
    expect(loadTone(85)).toBe("amber");
    expect(loadTone(100)).toBe("amber");
    expect(loadTone(101)).toBe("red");
  });
});
