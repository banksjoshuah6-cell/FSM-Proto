import type { TimeEntryKind } from "../../db/schema";

// Time arithmetic for the technician's clock.
//
// Entries always carry absolute instants, never a running total, because they
// are written on a phone that may be offline and may be closed and reopened
// mid-job. An entry whose `minutes` the device calculated is trusted over one
// recomputed from its timestamps: the device was there, and a stop sent hours
// later must not be inflated by the delay in delivering it.

export interface TimeEntryInput {
  kind: TimeEntryKind;
  startedAt: Date | string;
  endedAt: Date | string | null;
  minutes: number | null;
  billable?: boolean;
}

export function minutesBetween(from: Date | string, to: Date | string): number {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return ms <= 0 ? 0 : Math.round(ms / 60_000);
}

/** How long this entry counts for. A running clock contributes nothing yet. */
export function entryMinutes(entry: TimeEntryInput): number {
  if (entry.minutes !== null && entry.minutes >= 0) return entry.minutes;
  if (!entry.endedAt) return 0;
  return minutesBetween(entry.startedAt, entry.endedAt);
}

export function isRunning(entry: TimeEntryInput): boolean {
  return entry.endedAt === null && entry.minutes === null;
}

/**
 * At most one clock may run per visit per technician. Starting travel stops
 * work, and vice versa. Two open entries means something went wrong, so this
 * reports it rather than silently picking one.
 */
export function openEntries(entries: TimeEntryInput[]): TimeEntryInput[] {
  return entries.filter(isRunning);
}

export function openEntry(entries: TimeEntryInput[]): TimeEntryInput | null {
  const open = openEntries(entries);
  return open.length === 1 ? open[0] : (open[0] ?? null);
}

export function hasConflictingClocks(entries: TimeEntryInput[]): boolean {
  return openEntries(entries).length > 1;
}

export interface TimeRollup {
  travelMinutes: number;
  laborMinutes: number;
  breakMinutes: number;
  /** What the customer is charged for: everything billable, breaks excluded. */
  billableMinutes: number;
  /** Everything recorded, breaks included — the payroll number. */
  totalMinutes: number;
  running: boolean;
  /** Two clocks running at once, which should never happen. */
  conflicting: boolean;
}

export function rollupVisitTime(entries: TimeEntryInput[]): TimeRollup {
  let travelMinutes = 0;
  let laborMinutes = 0;
  let breakMinutes = 0;
  let billableMinutes = 0;

  for (const entry of entries) {
    const minutes = entryMinutes(entry);
    if (entry.kind === "travel") travelMinutes += minutes;
    else if (entry.kind === "labor") laborMinutes += minutes;
    else breakMinutes += minutes;

    // A break is never billable whatever the row claims; everything else is
    // billable unless it was explicitly marked otherwise.
    if (entry.kind !== "break" && entry.billable !== false) billableMinutes += minutes;
  }

  return {
    travelMinutes,
    laborMinutes,
    breakMinutes,
    billableMinutes,
    totalMinutes: travelMinutes + laborMinutes + breakMinutes,
    running: openEntries(entries).length > 0,
    conflicting: hasConflictingClocks(entries),
  };
}

export const TIME_ENTRY_KIND_LABEL: Record<TimeEntryKind, string> = {
  travel: "Travel",
  labor: "Work",
  break: "Break",
};

/** The order the clock's segmented control shows. */
export const TIME_ENTRY_KINDS: TimeEntryKind[] = ["travel", "labor", "break"];
