// Calendar dates are handled as YYYY-MM-DD strings and compared in UTC so a
// server's time zone can never shift a warranty expiry by a day.

const DAY_MS = 86_400_000;

export function parseIsoDate(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

export function toIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isIsoDate(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = parseIsoDate(value);
  return !Number.isNaN(ms) && toIso(ms) === value;
}

/**
 * The time zone "today" and timestamps are shown in. Cloud servers usually run
 * on UTC, which would flip the date at 7 PM Central, so set APP_TIME_ZONE
 * (e.g. America/Chicago) in production.
 */
export const APP_TIME_ZONE: string =
  (typeof process !== "undefined" && process.env.APP_TIME_ZONE) || Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The calendar date (YYYY-MM-DD) of a moment in time, in the app's time zone. */
export function isoDateOf(moment: Date, timeZone: string = APP_TIME_ZONE): string {
  // The en-CA locale formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(moment);
}

/** Today's calendar date in the app's time zone. */
export function todayIso(now: Date = new Date()): string {
  return isoDateOf(now);
}

/** A timestamp like "Sep 12, 2026, 8:15 PM" in the app's time zone. */
export function formatTimestamp(moment: Date): string {
  return moment.toLocaleString("en-US", { timeZone: APP_TIME_ZONE, dateStyle: "medium", timeStyle: "short" });
}

export function daysBetween(fromIso: string, toIsoDate: string): number {
  return Math.round((parseIsoDate(toIsoDate) - parseIsoDate(fromIso)) / DAY_MS);
}

export function addDays(iso: string, days: number): string {
  return toIso(parseIsoDate(iso) + days * DAY_MS);
}

export function ageYears(installIso: string, asOfIso: string): number {
  return (parseIsoDate(asOfIso) - parseIsoDate(installIso)) / (365.25 * DAY_MS);
}

export function yearOf(iso: string): number {
  return Number(iso.slice(0, 4));
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(parseIsoDate(iso)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function buildDate(year: number, month: number, dayOfMonth: number): string | null {
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) return null;
  const iso = toIso(Date.UTC(year, month - 1, dayOfMonth));
  return Number(iso.slice(5, 7)) === month ? iso : null;
}

/**
 * Accepts the date formats that show up in spreadsheet exports: 2026-03-14,
 * 2026/3/14, 3/14/2026, 3/14/26, Excel serial numbers, and Date objects.
 */
export function normalizeDate(input: unknown): string | null {
  if (input === null || input === undefined || input === "") return null;
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return toIso(Date.UTC(input.getFullYear(), input.getMonth(), input.getDate()));
  }
  if (typeof input === "number") {
    // Excel serial day numbers (1954–2119); day 0 is 1899-12-30.
    if (input > 20000 && input < 80000) return toIso(Date.UTC(1899, 11, 30) + Math.round(input) * DAY_MS);
    return null;
  }
  const s = String(input).trim();
  if (isIsoDate(s)) return s;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return buildDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    let year = Number(m[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    return buildDate(year, Number(m[1]), Number(m[2]));
  }
  return null;
}
