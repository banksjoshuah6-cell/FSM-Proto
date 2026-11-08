// Slows down password guessing: after MAX_FAILURES failed sign-ins for the
// same email within WINDOW_MS, further attempts are refused until the window
// passes. Kept in memory, so it resets on restart and is per server instance;
// swap for a shared store (Redis, the database) when running several instances.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 8;
const failures = new Map<string, { count: number; firstAt: number }>();

export function isRateLimited(key: string): boolean {
  const entry = failures.get(key);
  if (!entry) return false;
  if (Date.now() - entry.firstAt > WINDOW_MS) {
    failures.delete(key);
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

export function recordFailure(key: string): void {
  const entry = failures.get(key);
  if (!entry || Date.now() - entry.firstAt > WINDOW_MS) failures.set(key, { count: 1, firstAt: Date.now() });
  else entry.count++;
}

export function clearFailures(key: string): void {
  failures.delete(key);
}
