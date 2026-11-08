import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { schema, type Db } from "@/db";
import { formatMoney } from "@/lib/domain/money";
import { HOLD_REASON_LABEL, VISIT_OUTCOME_LABEL, VISIT_STATUS_LABEL } from "@/lib/domain/visits";
import { mergeTimeline, type TimelineEntry } from "@/lib/domain/timeline";

// Gathers one work order's story from the half-dozen tables it is scattered
// across, and hands it to the pure merge in domain/timeline.ts.
//
// Reading, not writing: nothing here changes anything, so it is safe to call
// from any page that wants to show the job's history.

const { workOrderComments, visits, visitNotes, visitParts, deficiencies, salesOrders, users, technicians } = schema;

const iso = (d: Date) => d.toISOString();

type PartRow = typeof visitParts.$inferSelect;
type NoteRow = { note: typeof visitNotes.$inferSelect; authorName: string | null };

/**
 * Everything that has happened to a work order, newest first.
 *
 * Comments are returned unfiltered; the caller decides which audience it is
 * rendering for and passes the result through `visibleTo`. Keeping the filter
 * out of the query means one code path serves the office page and the field
 * app, and the rule lives in one tested function rather than two WHERE clauses.
 */
export async function loadWorkOrderTimeline(db: Db, orgId: string, workOrderId: string): Promise<TimelineEntry[]> {
  const visitRows = await db
    .select({
      id: visits.id,
      seq: visits.seq,
      status: visits.status,
      outcome: visits.outcome,
      arrivedAt: visits.arrivedAt,
      completedAt: visits.completedAt,
      dispatchedAt: visits.dispatchedAt,
      acceptedAt: visits.acceptedAt,
      heldAt: visits.heldAt,
      holdReason: visits.holdReason,
      holdNote: visits.holdNote,
      workPerformed: visits.workPerformed,
      technicianName: technicians.displayName,
    })
    .from(visits)
    .leftJoin(technicians, eq(technicians.id, visits.technicianId))
    .where(and(eq(visits.organizationId, orgId), eq(visits.workOrderId, workOrderId)))
    .orderBy(asc(visits.seq));

  const visitIds = visitRows.map((v) => v.id);
  const seqById = new Map(visitRows.map((v) => [v.id, v.seq]));

  const [comments, notes, parts, found, orders] = await Promise.all([
    db
      .select({ comment: workOrderComments, authorName: users.name })
      .from(workOrderComments)
      .leftJoin(users, eq(users.id, workOrderComments.authorUserId))
      .where(and(eq(workOrderComments.organizationId, orgId), eq(workOrderComments.workOrderId, workOrderId)))
      .orderBy(asc(workOrderComments.createdAt)),
    visitIds.length
      ? db
          .select({ note: visitNotes, authorName: users.name })
          .from(visitNotes)
          .leftJoin(users, eq(users.id, visitNotes.authorUserId))
          .where(and(eq(visitNotes.organizationId, orgId), inArray(visitNotes.visitId, visitIds)))
      : Promise.resolve([] as NoteRow[]),
    visitIds.length
      ? db
          .select()
          .from(visitParts)
          .where(and(eq(visitParts.organizationId, orgId), inArray(visitParts.visitId, visitIds)))
      : Promise.resolve([] as PartRow[]),
    db
      .select({ deficiency: deficiencies, reporter: users.name })
      .from(deficiencies)
      .leftJoin(users, eq(users.id, deficiencies.reportedByUserId))
      .where(and(eq(deficiencies.organizationId, orgId), eq(deficiencies.workOrderId, workOrderId))),
    db
      .select()
      .from(salesOrders)
      .where(and(eq(salesOrders.organizationId, orgId), eq(salesOrders.workOrderId, workOrderId))),
  ]);

  const commentEntries: TimelineEntry[] = comments.map((c) => ({
    id: `comment:${c.comment.id}`,
    at: iso(c.comment.createdAt),
    kind: "comment",
    // The snapshot wins: the account may be long gone, and "someone, once" is
    // no use when you are working out who agreed to what.
    actor: c.comment.authorName || c.authorName || "Someone",
    title: c.comment.body,
    visibility: c.comment.visibility,
    commentId: c.comment.id,
    visitSeq: c.comment.visitId ? (seqById.get(c.comment.visitId) ?? null) : null,
  }));

  // One visit produces several moments. Only the ones somebody would want to
  // read about; "scheduled" and "accepted" are noise next to "arrived".
  const visitEntries: TimelineEntry[] = [];
  for (const v of visitRows) {
    const who = v.technicianName ?? "A technician";
    if (v.arrivedAt) {
      visitEntries.push({
        id: `arrived:${v.id}`,
        at: iso(v.arrivedAt),
        kind: "status",
        actor: who,
        title: "Arrived on site",
        visitSeq: v.seq,
      });
    }
    if (v.completedAt) {
      visitEntries.push({
        id: `completed:${v.id}`,
        at: iso(v.completedAt),
        kind: "status",
        actor: who,
        title: v.outcome ? `Visit completed — ${VISIT_OUTCOME_LABEL[v.outcome].toLowerCase()}` : "Visit completed",
        detail: v.workPerformed || undefined,
        visitSeq: v.seq,
      });
    }
    if (v.heldAt) {
      visitEntries.push({
        id: `held:${v.id}`,
        at: iso(v.heldAt),
        kind: "hold",
        actor: null,
        title: `Job parked — ${HOLD_REASON_LABEL[v.holdReason ?? "other"].toLowerCase()}`,
        detail: v.holdNote || undefined,
        visitSeq: v.seq,
      });
    }
    if (v.status === "cancelled") {
      visitEntries.push({
        id: `cancelled:${v.id}`,
        at: iso(v.completedAt ?? v.arrivedAt ?? v.dispatchedAt ?? v.acceptedAt ?? new Date(0)),
        kind: "status",
        actor: null,
        title: `Visit ${v.seq} ${VISIT_STATUS_LABEL.cancelled.toLowerCase()}`,
        visitSeq: v.seq,
      });
    }
  }

  const noteEntries: TimelineEntry[] = notes.map((n) => ({
    id: `note:${n.note.id}`,
    at: iso(n.note.createdAt),
    kind: "note",
    actor: n.authorName ?? "A technician",
    title: n.note.body,
    detail: n.note.visibility === "customer" ? "Shown to the customer" : undefined,
    visitSeq: seqById.get(n.note.visitId) ?? null,
  }));

  // Parts are rolled up per visit: twelve separate "part logged" lines would
  // bury everything else on a big job.
  const partsByVisit = new Map<string, PartRow[]>();
  for (const p of parts) {
    const list = partsByVisit.get(p.visitId);
    if (list) list.push(p);
    else partsByVisit.set(p.visitId, [p]);
  }
  const partEntries: TimelineEntry[] = [...partsByVisit.entries()].map(([visitId, used]) => {
    const latest = used.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));
    return {
      id: `parts:${visitId}`,
      at: iso(latest.createdAt),
      kind: "part",
      actor: null,
      title: `${used.length} ${used.length === 1 ? "part" : "parts"} used off the van`,
      detail: used.map((p) => `${p.quantity} × ${p.description}`).join(", "),
      visitSeq: seqById.get(visitId) ?? null,
    };
  });

  const deficiencyEntries: TimelineEntry[] = found.map((d) => ({
    id: `deficiency:${d.deficiency.id}`,
    at: iso(d.deficiency.reportedAt),
    kind: "deficiency",
    actor: d.reporter ?? "A technician",
    title: `Deficiency: ${d.deficiency.title}`,
    detail: [d.deficiency.detail, d.deficiency.estimateCents ? `Rough cost ${formatMoney(d.deficiency.estimateCents)}` : null]
      .filter(Boolean)
      .join(" · ") || undefined,
    visitSeq: d.deficiency.visitId ? (seqById.get(d.deficiency.visitId) ?? null) : null,
  }));

  const orderEntries: TimelineEntry[] = orders.flatMap((o) => {
    const rows: TimelineEntry[] = [
      { id: `so:${o.id}`, at: iso(o.createdAt), kind: "sales_order", actor: null, title: `${o.number} raised` },
    ];
    if (o.approvedAt) {
      rows.push({
        id: `so-ready:${o.id}`,
        at: iso(o.approvedAt),
        kind: "sales_order",
        actor: null,
        title: `${o.number} marked ready to charge`,
      });
    }
    return rows;
  });

  return mergeTimeline([commentEntries, visitEntries, noteEntries, partEntries, deficiencyEntries, orderEntries]);
}
