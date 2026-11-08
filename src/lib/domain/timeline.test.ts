import { describe, expect, it } from "vitest";
import type { CommentVisibility } from "../../db/schema";
import {
  canSeeComment,
  COMMENT_VISIBILITIES,
  COMMENT_VISIBILITY_CHIP,
  COMMENT_VISIBILITY_LABEL,
  countVisibleComments,
  mergeTimeline,
  TECHNICIAN_COMMENT_VISIBILITY,
  visibleTo,
  type Audience,
  type TimelineEntry,
} from "./timeline";

const AUDIENCES: Audience[] = ["office", "technician", "customer"];

const comment = (id: string, at: string, visibility: CommentVisibility): TimelineEntry => ({
  id,
  at,
  kind: "comment",
  actor: "Dana",
  title: "said something",
  visibility,
});

const event = (id: string, at: string): TimelineEntry => ({
  id,
  at,
  kind: "status",
  actor: null,
  title: "Visit completed",
});

describe("timeline: who may read a comment", () => {
  it("shows the office everything", () => {
    for (const v of COMMENT_VISIBILITIES) expect(canSeeComment(v, "office"), v).toBe(true);
  });

  it("keeps an office-only comment away from the technician and the customer", () => {
    expect(canSeeComment("office", "technician")).toBe(false);
    expect(canSeeComment("office", "customer")).toBe(false);
  });

  it("shows a technician-visible comment to the technician but not the customer", () => {
    expect(canSeeComment("technician", "technician")).toBe(true);
    expect(canSeeComment("technician", "customer")).toBe(false);
  });

  it("shows a customer-visible comment to everyone", () => {
    for (const a of AUDIENCES) expect(canSeeComment("customer", a), a).toBe(true);
  });

  it("never lets the customer see something the technician cannot", () => {
    // The reason visibility is one ordered setting rather than three switches:
    // this state is unreachable by construction.
    for (const v of COMMENT_VISIBILITIES) {
      if (canSeeComment(v, "customer")) expect(canSeeComment(v, "technician"), v).toBe(true);
    }
  });

  it("defaults a technician's own comment to something they can read back", () => {
    expect(canSeeComment(TECHNICIAN_COMMENT_VISIBILITY, "technician")).toBe(true);
    // And not to something only they and the customer see.
    expect(canSeeComment(TECHNICIAN_COMMENT_VISIBILITY, "customer")).toBe(false);
  });

  it("labels every visibility, in both long and short form", () => {
    for (const v of COMMENT_VISIBILITIES) {
      expect(COMMENT_VISIBILITY_LABEL[v], v).toBeTruthy();
      expect(COMMENT_VISIBILITY_CHIP[v], v).toBeTruthy();
    }
    expect(COMMENT_VISIBILITIES).toHaveLength(3);
  });
});

describe("timeline: filtering", () => {
  const entries = [
    comment("c1", "2026-11-04T09:00:00Z", "office"),
    comment("c2", "2026-11-04T10:00:00Z", "technician"),
    comment("c3", "2026-11-04T11:00:00Z", "customer"),
    event("e1", "2026-11-04T12:00:00Z"),
  ];

  it("gives the office the lot", () => {
    expect(visibleTo(entries, "office")).toHaveLength(4);
    expect(countVisibleComments(entries, "office")).toBe(3);
  });

  it("hides office-only comments from the technician", () => {
    const seen = visibleTo(entries, "technician");
    expect(seen.map((e) => e.id)).toEqual(["c2", "c3", "e1"]);
    expect(countVisibleComments(entries, "technician")).toBe(2);
  });

  it("shows the customer only what was addressed to them", () => {
    expect(countVisibleComments(entries, "customer")).toBe(1);
  });

  it("never hides what happened to the job, whoever is looking", () => {
    // Being parked or needing parts is not private. Anyone who can open the job
    // is entitled to know where it stands.
    for (const a of AUDIENCES) {
      expect(visibleTo(entries, a).some((e) => e.id === "e1"), a).toBe(true);
    }
  });

  it("treats a comment with no visibility set as internal", () => {
    const loose: TimelineEntry = { id: "x", at: "2026-11-04T09:00:00Z", kind: "comment", actor: "Dana", title: "hi" };
    expect(visibleTo([loose], "technician")).toHaveLength(0);
    expect(visibleTo([loose], "office")).toHaveLength(1);
  });
});

describe("timeline: ordering", () => {
  it("merges every source newest first", () => {
    const merged = mergeTimeline([
      [event("e1", "2026-11-04T09:00:00Z")],
      [comment("c1", "2026-11-04T11:00:00Z", "office")],
      [event("e2", "2026-11-04T10:00:00Z")],
    ]);
    expect(merged.map((e) => e.id)).toEqual(["c1", "e2", "e1"]);
  });

  it("orders two things recorded in the same second the same way every time", () => {
    // Otherwise the list reshuffles between page loads and a reader thinks
    // something changed.
    const at = "2026-11-04T09:00:00Z";
    const first = mergeTimeline([[event("bbb", at)], [event("aaa", at)]]);
    const second = mergeTimeline([[event("aaa", at)], [event("bbb", at)]]);
    expect(first.map((e) => e.id)).toEqual(second.map((e) => e.id));
    expect(first.map((e) => e.id)).toEqual(["aaa", "bbb"]);
  });

  it("copes with an empty job", () => {
    expect(mergeTimeline([])).toEqual([]);
    expect(mergeTimeline([[], []])).toEqual([]);
  });
});
