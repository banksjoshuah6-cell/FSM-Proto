// Scheduling arithmetic for the dispatch board and the technician's day.
//
// A visit's time is a calendar date plus minutes from local midnight, not an
// instant. The board is a local-time grid, the rest of the codebase already
// models calendar days as YYYY-MM-DD, and this makes dragging timezone-proof:
// moving a card 30 minutes can never land it on a different day because of a UTC
// boundary. Real instants (arrived_at and friends) stay timestamptz.
//
// Everything here is a pure function of its arguments, so it can be tested
// without a database, a browser, or a clock.

export const MINUTES_PER_DAY = 1440;

/** The earliest and latest the board will ever show, whatever the shift says. */
export const BOARD_MIN_MINUTE = 5 * 60;
export const BOARD_MAX_MINUTE = 22 * 60;

export interface Slot {
  startMinute: number;
  durationMinutes: number;
}

export function clampMinute(minute: number): number {
  if (!Number.isFinite(minute)) return 0;
  return Math.min(MINUTES_PER_DAY - 1, Math.max(0, Math.round(minute)));
}

/** Rounds to the nearest `step` minutes, staying inside the day. */
export function snapMinutes(minute: number, step = 15): number {
  if (step <= 0) return clampMinute(minute);
  return clampMinute(Math.round(clampMinute(minute) / step) * step);
}

/** "07:00" for an <input type="time">. */
export function minutesToTimeInput(minute: number): string {
  const m = clampMinute(minute);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Reads an <input type="time"> value. Returns null for anything unparseable. */
export function timeInputToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** "7:15 AM" — for labels people read. */
export function minutesToLabel(minute: number): string {
  const m = clampMinute(minute);
  const hour24 = Math.floor(m / 60);
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(m % 60).padStart(2, "0")} ${hour24 < 12 ? "AM" : "PM"}`;
}

/** "2h", "1h 30m", "45m". */
export function formatDuration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export function slotEnd(slot: Slot): number {
  return slot.startMinute + slot.durationMinutes;
}

/**
 * Do two slots overlap? Touching edges do not: a job ending at 11:00 and one
 * starting at 11:00 are back to back, not double-booked.
 */
export function overlaps(a: Slot, b: Slot): boolean {
  return a.startMinute < slotEnd(b) && b.startMinute < slotEnd(a);
}

/**
 * Assigns each slot the lowest lane where it does not overlap, so overlapping
 * visits stack inside one technician's row instead of hiding each other.
 * Dispatchers double-book deliberately, so this never rejects anything.
 *
 * Returns the lane per input index, and how many lanes the row needs.
 */
export function layoutLanes(slots: Slot[]): { lanes: number[]; laneCount: number } {
  const order = slots
    .map((slot, index) => ({ slot, index }))
    .sort((a, b) => a.slot.startMinute - b.slot.startMinute || slotEnd(a.slot) - slotEnd(b.slot) || a.index - b.index);

  const lanes = new Array<number>(slots.length).fill(0);
  // The end minute of the last slot placed in each lane.
  const laneEnds: number[] = [];

  for (const { slot, index } of order) {
    let lane = laneEnds.findIndex((end) => end <= slot.startMinute);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(slotEnd(slot));
    } else {
      laneEnds[lane] = slotEnd(slot);
    }
    lanes[index] = lane;
  }

  return { lanes, laneCount: Math.max(1, laneEnds.length) };
}

/** Which slots collide with at least one other, by input index. */
export function overlappingIndexes(slots: Slot[]): Set<number> {
  const hits = new Set<number>();
  for (let i = 0; i < slots.length; i++) {
    for (let j = i + 1; j < slots.length; j++) {
      if (overlaps(slots[i], slots[j])) {
        hits.add(i);
        hits.add(j);
      }
    }
  }
  return hits;
}

export interface Shift {
  shiftStartMinute: number;
  shiftEndMinute: number;
}

/**
 * The window the board draws: wide enough for every shift and every scheduled
 * visit, padded by half an hour, rounded out to whole hours, and clamped so one
 * 3am emergency cannot stretch the grid to 24 hours.
 */
export function boardWindow(shifts: Shift[], slots: Slot[]): { startMinute: number; endMinute: number } {
  let earliest = Number.POSITIVE_INFINITY;
  let latest = Number.NEGATIVE_INFINITY;

  for (const s of shifts) {
    earliest = Math.min(earliest, s.shiftStartMinute);
    latest = Math.max(latest, s.shiftEndMinute);
  }
  for (const slot of slots) {
    earliest = Math.min(earliest, slot.startMinute);
    latest = Math.max(latest, slotEnd(slot));
  }
  if (!Number.isFinite(earliest) || !Number.isFinite(latest)) {
    return { startMinute: 7 * 60, endMinute: 17 * 60 };
  }

  const start = Math.floor((earliest - 30) / 60) * 60;
  const end = Math.ceil((latest + 30) / 60) * 60;
  return {
    startMinute: Math.max(BOARD_MIN_MINUTE, Math.min(start, BOARD_MAX_MINUTE - 60)),
    endMinute: Math.min(BOARD_MAX_MINUTE, Math.max(end, BOARD_MIN_MINUTE + 60)),
  };
}

/**
 * The first minute a job of `durationMinutes` fits in this technician's day:
 * a gap between booked work if there is one, otherwise after the last job.
 * Used when a card is dropped on a week cell, which has no time axis.
 */
export function nextFreeMinute(slots: Slot[], shift: Shift, durationMinutes = 120): number {
  const booked = [...slots].sort((a, b) => a.startMinute - b.startMinute);
  let cursor = shift.shiftStartMinute;

  for (const slot of booked) {
    if (slot.startMinute - cursor >= durationMinutes) return snapMinutes(cursor);
    cursor = Math.max(cursor, slotEnd(slot));
  }
  return snapMinutes(Math.min(cursor, MINUTES_PER_DAY - durationMinutes));
}

export function bookedMinutes(slots: Slot[]): number {
  return slots.reduce((total, slot) => total + Math.max(0, slot.durationMinutes), 0);
}

/** How full a technician's day is, as a whole percentage. */
export function loadPct(minutes: number, capacityMinutes: number): number {
  if (capacityMinutes <= 0) return 0;
  return Math.round((minutes / capacityMinutes) * 100);
}

export type LoadTone = "green" | "amber" | "red";

/** Under 85% is comfortable, up to 100% is full, over is overbooked. */
export function loadTone(pct: number): LoadTone {
  if (pct > 100) return "red";
  if (pct >= 85) return "amber";
  return "green";
}

/**
 * The fill colour of a technician's capacity bar.
 *
 * Here rather than inline in the board, where the same ternary appeared twice —
 * once for the day row and once for the week row.
 */
export function loadBarClass(pct: number): string {
  const tone = loadTone(pct);
  return tone === "red" ? "bg-bad" : tone === "amber" ? "bg-warn" : "bg-ok";
}
