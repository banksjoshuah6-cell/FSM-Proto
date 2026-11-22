import { z } from "zod";

// What a technician proposes to fix something they found.
//
// Kept as its own module, importing nothing from the schema, so src/db/schema.ts
// can use the type for its jsonb column without the two files importing each
// other.
//
// Stored as JSON on the deficiency rather than as a child table. These are not
// inventory and nothing queries them on their own: they are written once with
// the write-up, read back when that write-up is edited, and then turned into
// real quote_lines rows the moment the office quotes it. A child table would
// add reconciliation to the offline sync path — matching rows by clientId on
// every edit — to store a list that always travels as part of one payload.

export interface ProposedPart {
  /** The manufacturer's number, which is what actually gets ordered. */
  partNumber: string;
  description: string;
  quantity: number;
  /** What the technician found it for, per unit. */
  unitCostCents: number;
}

export const ProposedPartSchema = z.object({
  partNumber: z.string().trim().max(60).default(""),
  description: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(10_000).default(1),
  unitCostCents: z.number().int().min(0).max(100_000_000).default(0),
});

/** At most this many parts on one write-up, so a bad payload cannot be unbounded. */
export const MAX_PROPOSED_PARTS = 40;

export const ProposedPartsSchema = z.array(ProposedPartSchema).max(MAX_PROPOSED_PARTS).default([]);

/** The longest job a technician can estimate from the field: two eight-hour days. */
export const MAX_ESTIMATED_LABOR_MINUTES = 16 * 60;

export function partsSubtotalCents(parts: ProposedPart[]): number {
  return parts.reduce((total, part) => total + Math.round(part.quantity * part.unitCostCents), 0);
}

/** "1.5" from 90 minutes, for an hours box on a phone. */
export function minutesToHoursInput(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "";
  return String(Math.round((minutes / 60) * 100) / 100);
}

/** Hours typed on a phone back into whole minutes, or null when blank or nonsense. */
export function hoursInputToMinutes(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hours = Number(trimmed);
  if (!Number.isFinite(hours) || hours <= 0) return null;
  const minutes = Math.round(hours * 60);
  return minutes > MAX_ESTIMATED_LABOR_MINUTES ? MAX_ESTIMATED_LABOR_MINUTES : minutes;
}

/** How a part reads on a document the customer sees: number first, since that is what gets ordered. */
export function describePart(part: ProposedPart): string {
  const number = part.partNumber.trim();
  return number ? `${part.description} (${number})` : part.description;
}
