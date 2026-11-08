import type { CommentVisibility } from "../../db/schema";

// The story of a work order: what people said about it, interleaved with what
// actually happened to it.
//
// Dispatch, the parts desk and whoever is on site are all working the same
// customer problem across however many trips it takes, and until now each could
// only see their own corner of it. One list, read top to bottom, is how someone
// picking the job up finds out where it stands.
//
// Everything here is pure, so the ordering and — more importantly — the rules
// about who may read what can be tested without a database.

/** Who is looking at the timeline. */
export type Audience = "office" | "technician" | "customer";

/**
 * Visibility widens in one direction: office → technician → customer.
 *
 * An ordered setting rather than a set of switches, because "the customer can
 * read it but the technician cannot" is not a state anyone wants, and three
 * booleans would let somebody create it by accident.
 */
const VISIBILITY_RANK: Record<CommentVisibility, number> = { office: 0, technician: 1, customer: 2 };
const AUDIENCE_RANK: Record<Audience, number> = { office: 0, technician: 1, customer: 2 };

/** May this audience read a comment set to this visibility? */
export function canSeeComment(visibility: CommentVisibility, audience: Audience): boolean {
  // The office sees everything. Everyone else sees only what has been widened
  // at least as far as them.
  if (audience === "office") return true;
  return VISIBILITY_RANK[visibility] >= AUDIENCE_RANK[audience];
}

export const COMMENT_VISIBILITY_LABEL: Record<CommentVisibility, string> = {
  office: "Office only",
  technician: "Office and the technician",
  customer: "Everyone, including the customer",
};

/** Short form, for the chip on a comment that is already in a list. */
export const COMMENT_VISIBILITY_CHIP: Record<CommentVisibility, string> = {
  office: "Internal",
  technician: "Tech can see",
  customer: "Customer can see",
};

export const COMMENT_VISIBILITIES: CommentVisibility[] = ["office", "technician", "customer"];

/**
 * What a technician's own comment defaults to.
 *
 * Office-only would be perverse — they would not be able to read what they just
 * wrote — and customer-visible is not theirs to decide.
 */
export const TECHNICIAN_COMMENT_VISIBILITY: CommentVisibility = "technician";

export type TimelineKind =
  | "comment"
  | "status"
  | "note"
  | "part"
  | "deficiency"
  | "hold"
  | "release"
  | "sales_order"
  | "opened";

export interface TimelineEntry {
  id: string;
  /** ISO instant. Strings rather than Dates so the shape survives JSON. */
  at: string;
  kind: TimelineKind;
  /** The person, when there is one. Events like "parts logged" may have none. */
  actor: string | null;
  title: string;
  detail?: string;
  /** Comments only; events are visible to whoever can see the job at all. */
  visibility?: CommentVisibility;
  /** Comments only: the row id, so the office can change who may read it. */
  commentId?: string;
  visitSeq?: number | null;
}

/** Recorded events are not addressed to anyone; only comments are. */
export function isComment(entry: TimelineEntry): boolean {
  return entry.kind === "comment";
}

/**
 * Merges every source into one list, newest first.
 *
 * Ties are broken by id rather than left to the sort's whim, so two things
 * recorded in the same second do not swap places between page loads and make a
 * reader think something changed.
 */
export function mergeTimeline(groups: TimelineEntry[][]): TimelineEntry[] {
  return groups
    .flat()
    .sort((a, b) => {
      const byTime = new Date(b.at).getTime() - new Date(a.at).getTime();
      return byTime !== 0 ? byTime : a.id.localeCompare(b.id);
    });
}

/**
 * The timeline as one audience may read it.
 *
 * Only comments are filtered. What happened to the job — it was parked, a
 * deficiency was raised — is not private: anyone who can open the job at all
 * is entitled to know where it stands.
 */
export function visibleTo(entries: TimelineEntry[], audience: Audience): TimelineEntry[] {
  return entries.filter((e) => !isComment(e) || canSeeComment(e.visibility ?? "office", audience));
}

/** How many comments this audience would actually see. */
export function countVisibleComments(entries: TimelineEntry[], audience: Audience): number {
  return visibleTo(entries, audience).filter(isComment).length;
}
