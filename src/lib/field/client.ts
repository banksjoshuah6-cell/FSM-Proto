"use client";

import type { MutationResult, MutationType } from "@/lib/domain/field-mutations";

// How the technician app talks to the office.
//
// Every write goes through `send`. That is the whole point of this file: when
// the offline queue arrives it is inserted here, behind the same function, and
// nothing that calls it has to change. Callers already treat a write as
// something that may come back with a warning, which is the shape an offline
// replay needs too.

const DEVICE_KEY = "aventra.deviceId";

/** A stable id for this installation, so the office can tell devices apart. */
export function deviceId(): string {
  if (typeof window === "undefined") return "server";
  let id = window.localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    window.localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

/** Monotonic within this tab, so a burst of taps replays in the order made. */
let seq = Date.now() % 1_000_000;
function nextSeq(): number {
  return seq++;
}

export interface SendOptions {
  type: MutationType;
  visitId: string;
  payload: Record<string, unknown>;
  /**
   * The mutation's id. Decided by the caller when the technician does the
   * thing, not when the request goes out, so that tapping "try again" after a
   * lost response resends the same id and the office does nothing twice.
   * Omitted only for writes that are harmless to repeat.
   */
  id?: string;
}

export class SyncError extends Error {
  constructor(
    message: string,
    readonly code: string,
    /** Whether sending the same thing again could succeed. */
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

/**
 * Records one thing the technician did.
 *
 * Throws only when the office genuinely could not be reached or refused the
 * write; a successful call may still carry a `warning`, which the caller shows
 * without treating it as a failure.
 */
export async function send(options: SendOptions): Promise<MutationResult> {
  let response: Response;
  try {
    response = await fetch("/api/field/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: deviceId(),
        mutations: [
          {
            id: options.id ?? crypto.randomUUID(),
            seq: nextSeq(),
            type: options.type,
            visitId: options.visitId,
            payload: options.payload,
            clientTimestamp: new Date().toISOString(),
            deviceId: deviceId(),
          },
        ],
      }),
    });
  } catch {
    throw new SyncError("Couldn't reach the office. Check your signal and try again.", "NETWORK", true);
  }

  if (response.status === 401) {
    throw new SyncError("Your session has expired. Sign in again to save this.", "AUTH", true);
  }
  if (response.status === 403 || response.status === 400) {
    // The office answered and said no: a missing technician profile, or a
    // batch it cannot read. Trying again will not change that.
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new SyncError(body?.message || "The office wouldn't accept that.", response.status === 403 ? "FORBIDDEN" : "MALFORMED", false);
  }
  if (!response.ok) {
    // Transport-level: the office never applied it, so this is worth retrying.
    throw new SyncError("Couldn't reach the office. Try again in a moment.", "NETWORK", true);
  }

  const body = (await response.json()) as { results: MutationResult[] };
  const result = body.results?.[0];
  if (!result) throw new SyncError("The office didn't answer properly.", "SERVER", true);
  if (result.status === "rejected") {
    throw new SyncError(result.message || "The office wouldn't accept that.", result.code ?? "REJECTED", false);
  }
  return result;
}

/** An ISO instant for right now, which is what every payload records. */
export function now(): string {
  return new Date().toISOString();
}

/** Minutes between two instants, never negative. */
export function minutesBetween(from: string, to: string): number {
  return Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000));
}
