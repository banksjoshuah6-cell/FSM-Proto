"use client";

import { cx } from "@/components/ui";
import type { BoardVisit } from "@/lib/fsm/board";
import { formatDuration, minutesToLabel } from "@/lib/domain/schedule";
import { HOLD_REASON_LABEL, isHeld, VISIT_STATUS_LABEL } from "@/lib/domain/visits";

// Status drives the card's colour and its left border. Trade is only the short
// code chip. One signal per channel: a board where everything is coloured tells
// you nothing at a glance.
//
// Every value here is a token, which is what lets the board run dark: the page
// sets data-theme="dark" and `bg-ok-pale` re-points to a dark tint without a
// single class changing. `bg-white` was the one literal and the one thing that
// would have stayed stubbornly white on a near-black board.
const STATUS_STYLE: Record<string, { body: string; edge: string; dot: string }> = {
  unassigned: { body: "bg-surface", edge: "border-l-ink-faint", dot: "bg-ink-faint" },
  scheduled: { body: "bg-brand-pale", edge: "border-l-brand", dot: "bg-brand" },
  dispatched: { body: "bg-warn-pale", edge: "border-l-warn", dot: "bg-warn" },
  accepted: { body: "bg-warn-pale", edge: "border-l-warn", dot: "bg-warn" },
  traveling: { body: "bg-warn-pale", edge: "border-l-accent", dot: "bg-accent" },
  on_site: { body: "bg-ok-pale", edge: "border-l-ok", dot: "bg-ok" },
  paused: { body: "bg-warn-pale", edge: "border-l-ink-soft", dot: "bg-ink-soft" },
  completed: { body: "bg-ok-pale", edge: "border-l-ok", dot: "bg-ok" },
  cancelled: { body: "bg-bad-pale", edge: "border-l-bad", dot: "bg-bad" },
};

export function shortCustomer(visit: BoardVisit): string {
  return visit.customerName ?? "In-house";
}

/** A one-line summary for tooltips and for cards too narrow to show anything. */
export function visitTitle(visit: BoardVisit): string {
  const when =
    visit.startMinute !== null ? `${minutesToLabel(visit.startMinute)} · ${formatDuration(visit.durationMinutes)}` : "Not scheduled";
  return [
    `${visit.number} — ${visit.title}`,
    shortCustomer(visit),
    visit.siteName,
    visit.assetName,
    when,
    VISIT_STATUS_LABEL[visit.status],
    isHeld(visit) ? `On hold — ${HOLD_REASON_LABEL[visit.holdReason ?? "other"]}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

/**
 * The card body, shared by the day grid, the week cells, and the backlog rail.
 * Purely presentational: positioning and drag handling belong to the grid.
 */
export function VisitCardBody({
  visit,
  overdue = false,
  overlapping = false,
  compact = false,
}: {
  visit: BoardVisit;
  overdue?: boolean;
  overlapping?: boolean;
  compact?: boolean;
}) {
  const style = STATUS_STYLE[visit.status] ?? STATUS_STYLE.scheduled;
  const tone = overdue ? { ...style, body: "bg-bad-pale", edge: "border-l-bad" } : style;

  if (compact) {
    return (
      <span className={cx("flex min-w-0 items-center gap-1", tone.body)}>
        <span className={cx("size-1.5 shrink-0 rounded-full", tone.dot)} />
        <span className="truncate font-semibold text-ink">{shortCustomer(visit)}</span>
      </span>
    );
  }

  return (
    <>
      <span className="flex min-w-0 items-center gap-1">
        <span className={cx("size-1.5 shrink-0 rounded-full", tone.dot)} />
        <span className="truncate font-semibold text-ink">{shortCustomer(visit)}</span>
        {isHeld(visit) && <span className="chip ml-auto shrink-0">HELD</span>}
        {overlapping && !isHeld(visit) && <span className="ml-auto shrink-0 text-bad" aria-hidden="true">●</span>}
      </span>
      <span className="block truncate text-ink-soft">{visit.siteName ?? visit.title}</span>
      <span className="flex min-w-0 items-center gap-1 text-ink-faint">
        {visit.tradeCode && <span className="chip">{visit.tradeCode}</span>}
        <span className="truncate">{visit.assetName ?? visit.number}</span>
        <span className="ml-auto shrink-0">{formatDuration(visit.durationMinutes)}</span>
      </span>
    </>
  );
}

/** The class names a positioned card needs, so day and week views agree. */
export function cardClasses(visit: BoardVisit, overdue: boolean): string {
  const style = STATUS_STYLE[visit.status] ?? STATUS_STYLE.scheduled;
  // A parked job keeps its real status colour but reads as parked at a glance,
  // so a dispatcher scanning the board never mistakes it for live work.
  if (isHeld(visit)) return cx("board-card board-card-held", style.edge);
  return cx("board-card", overdue ? "bg-bad-pale border-l-bad" : cx(style.body, style.edge));
}
