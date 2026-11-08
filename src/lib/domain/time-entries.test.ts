import { describe, expect, it } from "vitest";
import type { TimeEntryKind } from "../../db/schema";
import {
  entryMinutes,
  hasConflictingClocks,
  isRunning,
  minutesBetween,
  openEntry,
  rollupVisitTime,
  type TimeEntryInput,
} from "./time-entries";

const at = (hhmm: string) => `2026-11-03T${hhmm}:00.000Z`;

function entry(kind: TimeEntryKind, start: string, end: string | null, minutes: number | null = null, billable = true): TimeEntryInput {
  return { kind, startedAt: at(start), endedAt: end ? at(end) : null, minutes, billable };
}

describe("time entries: arithmetic", () => {
  it("measures whole minutes between two instants", () => {
    expect(minutesBetween(at("08:00"), at("09:30"))).toBe(90);
    expect(minutesBetween(at("08:00"), at("08:00"))).toBe(0);
  });

  it("never returns negative minutes from a clock that went backwards", () => {
    // Phone clocks drift and get corrected mid-job; that must not subtract time.
    expect(minutesBetween(at("09:00"), at("08:00"))).toBe(0);
  });

  it("trusts the minutes the device sent over the timestamps", () => {
    // The device was there. A stop delivered hours late must not be inflated by
    // the delay in getting it to the server.
    expect(entryMinutes(entry("labor", "08:00", "12:00", 45))).toBe(45);
  });

  it("falls back to the timestamps when the device sent no total", () => {
    expect(entryMinutes(entry("labor", "08:00", "09:15"))).toBe(75);
  });

  it("counts a running clock as nothing yet", () => {
    expect(entryMinutes(entry("labor", "08:00", null))).toBe(0);
    expect(isRunning(entry("labor", "08:00", null))).toBe(true);
    expect(isRunning(entry("labor", "08:00", "09:00"))).toBe(false);
  });

  it("accepts a stop with no matching start, because the payload is self-sufficient", () => {
    // An offline stop carries absolute start, end, and total, so a lost start
    // does not cost the technician the time.
    expect(entryMinutes({ kind: "labor", startedAt: at("08:00"), endedAt: at("09:20"), minutes: 80 })).toBe(80);
  });

  it("treats a zero-minute entry as zero rather than recomputing it", () => {
    expect(entryMinutes(entry("labor", "08:00", "09:00", 0))).toBe(0);
  });
});

describe("time entries: the open clock", () => {
  it("finds the one running entry", () => {
    const entries = [entry("travel", "08:00", "08:30"), entry("labor", "08:30", null)];
    expect(openEntry(entries)?.kind).toBe("labor");
    expect(hasConflictingClocks(entries)).toBe(false);
  });

  it("returns nothing when every clock is stopped", () => {
    expect(openEntry([entry("labor", "08:00", "09:00")])).toBeNull();
    expect(openEntry([])).toBeNull();
  });

  it("detects two clocks running at once instead of quietly picking one", () => {
    const entries = [entry("travel", "08:00", null), entry("labor", "08:10", null)];
    expect(hasConflictingClocks(entries)).toBe(true);
    expect(rollupVisitTime(entries).conflicting).toBe(true);
  });
});

describe("time entries: visit roll-up", () => {
  it("sums each kind separately", () => {
    const r = rollupVisitTime([
      entry("travel", "07:30", "08:00"),
      entry("labor", "08:00", "10:00"),
      entry("break", "10:00", "10:30"),
    ]);
    expect(r.travelMinutes).toBe(30);
    expect(r.laborMinutes).toBe(120);
    expect(r.breakMinutes).toBe(30);
  });

  it("bills travel and work but never a break", () => {
    const r = rollupVisitTime([
      entry("travel", "07:30", "08:00"),
      entry("labor", "08:00", "10:00"),
      entry("break", "10:00", "10:30"),
    ]);
    expect(r.billableMinutes).toBe(150);
    // Payroll still wants the break.
    expect(r.totalMinutes).toBe(180);
  });

  it("excludes a break from billing even if the row claims it is billable", () => {
    const r = rollupVisitTime([{ kind: "break", startedAt: at("10:00"), endedAt: at("10:30"), minutes: 30, billable: true }]);
    expect(r.billableMinutes).toBe(0);
    expect(r.breakMinutes).toBe(30);
  });

  it("honours work explicitly marked unbillable, such as a warranty callback", () => {
    const r = rollupVisitTime([entry("labor", "08:00", "09:00", null, false)]);
    expect(r.laborMinutes).toBe(60);
    expect(r.billableMinutes).toBe(0);
  });

  it("reports a running clock without counting it", () => {
    const r = rollupVisitTime([entry("labor", "08:00", "09:00"), entry("travel", "09:00", null)]);
    expect(r.running).toBe(true);
    expect(r.totalMinutes).toBe(60);
  });

  it("sums overlapping entries as they were recorded rather than inventing a merge", () => {
    // Two clocks that overlap is a data problem for a person to look at, not
    // something to silently paper over by de-overlapping the maths.
    const r = rollupVisitTime([entry("labor", "08:00", "10:00"), entry("travel", "09:00", "10:00")]);
    expect(r.totalMinutes).toBe(180);
    expect(r.laborMinutes).toBe(120);
    expect(r.travelMinutes).toBe(60);
  });

  it("is all zeroes for a visit nobody has clocked into", () => {
    const r = rollupVisitTime([]);
    expect(r).toEqual({
      travelMinutes: 0,
      laborMinutes: 0,
      breakMinutes: 0,
      billableMinutes: 0,
      totalMinutes: 0,
      running: false,
      conflicting: false,
    });
  });
});
