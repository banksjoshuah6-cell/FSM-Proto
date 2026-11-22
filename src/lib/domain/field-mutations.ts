import { z } from "zod";
import { MAX_ESTIMATED_LABOR_MINUTES, ProposedPartsSchema } from "@/lib/domain/deficiency-parts";

// The contract between a technician's phone and the server.
//
// Shared by both sides and free of any server import, so the app validates a
// mutation before queueing it and the server validates the same shape again on
// arrival. Every payload carries absolute values rather than deltas, because
// one of these may be written on a phone with no signal and delivered hours
// later: "stopped the clock at 15:42" survives that, "add 20 minutes" does not.

const uuid = z.string().uuid();
const instant = z.string().datetime({ offset: true });

/** What a technician records about something they found but did not fix. */
const deficiencyFields = {
  title: z.string().trim().min(3).max(200),
  detail: z.string().max(4000).optional(),
  severity: z.enum(["safety", "failing", "worn", "advisory"]),
  estimateCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  partsNeeded: z.string().max(1000).optional(),
  /**
   * The parts they looked up, each becoming its own quote line. Optional
   * because a phone running an older build will not send it, and an offline
   * queue can hold mutations written weeks before an update.
   */
  proposedParts: ProposedPartsSchema.optional(),
  estimatedLaborMinutes: z.number().int().min(0).max(MAX_ESTIMATED_LABOR_MINUTES).nullable().optional(),
} as const;

export const MUTATION_SCHEMAS = {
  /** Accept, travel, arrive, pause, complete. */
  "visit.status": z.object({
    to: z.enum(["accepted", "traveling", "on_site", "paused", "completed"]),
    at: instant,
  }),
  /** The write-up: what was done and what to tell the customer. */
  "visit.work": z.object({
    workPerformed: z.string().max(4000).optional(),
    recommendations: z.string().max(4000).optional(),
    outcome: z.enum(["resolved", "follow_up_needed", "parts_needed", "no_access", "customer_declined"]).optional(),
  }),
  /** Start a clock. Stopping sends time.stop with the whole entry. */
  "time.start": z.object({
    clientId: uuid,
    kind: z.enum(["travel", "labor", "break"]),
    startedAt: instant,
  }),
  /**
   * Stop a clock. Carries the start as well as the end, so an entry whose
   * time.start never arrived is still created complete and correct.
   */
  "time.stop": z.object({
    clientId: uuid,
    kind: z.enum(["travel", "labor", "break"]),
    startedAt: instant,
    endedAt: instant,
    minutes: z.number().int().min(0).max(24 * 60),
    note: z.string().max(500).optional(),
  }),
  /** Time somebody forgot to clock, entered by hand afterwards. */
  "time.manual": z.object({
    clientId: uuid,
    kind: z.enum(["travel", "labor", "break"]),
    startedAt: instant,
    endedAt: instant,
    minutes: z.number().int().min(1).max(24 * 60),
    note: z.string().max(500).optional(),
  }),
  /** A part taken off the van. */
  "part.add": z.object({
    clientId: uuid,
    description: z.string().trim().min(1).max(200),
    quantity: z.number().positive().max(9999),
    kind: z.enum(["part", "labor", "travel", "other"]).default("part"),
    priceBookItemId: uuid.nullable().optional(),
  }),
  "part.remove": z.object({ clientId: uuid }),
  /** A message to the office on the job thread, not a record of the work. */
  "comment.add": z.object({
    clientId: uuid,
    body: z.string().trim().min(1).max(4000),
  }),
  "note.add": z.object({
    clientId: uuid,
    body: z.string().trim().min(1).max(4000),
    visibility: z.enum(["internal", "customer"]).default("internal"),
  }),
  /** Something wrong that is not being fixed on this trip. */
  "deficiency.add": z.object({ clientId: uuid, ...deficiencyFields }),
  /**
   * Correcting a write-up. Addressed by the same clientId the phone made when
   * it wrote the deficiency, so an edit made with no signal still finds the
   * right row when it arrives. One shape for both, so the two cannot drift.
   */
  "deficiency.update": z.object({ clientId: uuid, ...deficiencyFields }),
} as const;

export type MutationType = keyof typeof MUTATION_SCHEMAS;

export const MUTATION_TYPES = Object.keys(MUTATION_SCHEMAS) as MutationType[];

export interface Mutation<T extends MutationType = MutationType> {
  /** The device's own id for this mutation: the idempotency key. */
  id: string;
  /** Monotonic per device, so a batch replays in the order it happened. */
  seq: number;
  type: T;
  visitId: string;
  payload: z.input<(typeof MUTATION_SCHEMAS)[T]>;
  clientTimestamp: string;
  deviceId: string;
}

export const MutationEnvelope = z.object({
  id: uuid,
  seq: z.number().int().min(0),
  type: z.enum(MUTATION_TYPES as [MutationType, ...MutationType[]]),
  visitId: uuid,
  payload: z.unknown(),
  clientTimestamp: instant,
  deviceId: z.string().min(1).max(100),
});

export const SyncRequest = z.object({
  deviceId: z.string().min(1).max(100),
  clientVersion: z.string().max(40).optional(),
  // Batches are bounded so one phone cannot post a day's work in a single
  // request the server has to hold in memory.
  mutations: z.array(MutationEnvelope).min(1).max(50),
});

/** Business outcomes, which are never HTTP errors — see the route handler. */
export type MutationOutcome = "applied" | "replayed" | "rejected";

export interface MutationResult {
  id: string;
  status: MutationOutcome;
  /** The row that was created, when there is one. */
  entityId?: string;
  /** Applied, but something the technician should be told about. */
  warning?: string;
  code?: string;
  message?: string;
}

/** Codes a client must not retry: the mutation will never succeed as sent. */
export const TERMINAL_CODES = ["VALIDATION", "NOT_FOUND", "FORBIDDEN", "TRANSITION_ILLEGAL", "VISIT_CLOSED"] as const;

export function isTerminal(code: string | undefined): boolean {
  return code !== undefined && (TERMINAL_CODES as readonly string[]).includes(code);
}
