"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useOptimistic, useRef, useState, useTransition } from "react";
import { cx } from "@/components/ui";
import {
  bookedMinutes,
  formatDuration,
  layoutLanes,
  loadBarClass,
  loadPct,
  minutesToLabel,
  nextFreeMinute,
  overlappingIndexes,
  snapMinutes,
  type Slot,
} from "@/lib/domain/schedule";
import { isVisitOverdue } from "@/lib/domain/visits";
import type { BoardTechnician, BoardVisit } from "@/lib/fsm/board";
import { scheduleVisit, setVisitWindow } from "./actions";
import { NowLine } from "./now-line";
import { cardClasses, initialsOf, VisitCardBody, visitTitle } from "./visit-card";

const LANE_HEIGHT = 44;
const ROW_HEADER_PX = 150;
const DRAG_THRESHOLD_PX = 4;
const SNAP_MINUTES = 15;
const EDGE_SCROLL_PX = 48;
const MIN_DURATION = 15;
const MAX_DURATION = 12 * 60;

type Move =
  | { type: "move"; id: string; technicianId: string; date: string; startMinute: number }
  | { type: "resize"; id: string; startMinute: number; durationMinutes: number };

/**
 * Which part of the card is being dragged. Stretching from the left edge keeps
 * the end of the job where it is and moves its start, which is how a dispatcher
 * says "this one needs to start earlier"; stretching from the right keeps the
 * start and makes the job longer.
 */
type DragMode = "move" | "resize-end" | "resize-start";

/**
 * A place a card can be dropped. The day view has one per technician row and
 * reads a time off the x position; the week view has one per technician-and-day
 * cell and picks the first free slot instead. Describing both the same way means
 * there is one drag implementation rather than two that drift apart.
 */
interface Zone {
  technicianId: string;
  date: string;
  rect: DOMRect;
  readsTime: boolean;
}

interface DragState {
  pointerId: number;
  visitId: string;
  mode: DragMode;
  grabOffsetPx: number;
  originX: number;
  originY: number;
  started: boolean;
  durationMinutes: number;
  zones: Zone[];
  technicianId: string;
  date: string;
  startMinute: number;
}

export function BoardGrid({
  view,
  dates,
  technicians,
  visits,
  windowStart,
  windowEnd,
  pxPerMinute,
  canEdit,
  today,
  timeZone,
}: {
  view: "day" | "week";
  dates: string[];
  technicians: BoardTechnician[];
  visits: BoardVisit[];
  windowStart: number;
  windowEnd: number;
  pxPerMinute: number;
  canEdit: boolean;
  today: string;
  /** The zone the board's minutes are in, for the now line. */
  timeZone: string;
}) {
  // useOptimistic discards its value when the transition settles, so a refused
  // move snaps back on its own with no rollback bookkeeping. The lock version
  // is bumped too, matching what the server does, so a second move made before
  // the fresh data arrives does not send the version the first one consumed.
  const [shown, applyMove] = useOptimistic(visits, (state: BoardVisit[], move: Move) =>
    state.map((v) => {
      if (v.id !== move.id) return v;
      return move.type === "move"
        ? { ...v, technicianId: move.technicianId, scheduledDate: move.date, startMinute: move.startMinute, lockVersion: v.lockVersion + 1 }
        : { ...v, startMinute: move.startMinute, durationMinutes: move.durationMinutes, lockVersion: v.lockVersion + 1 };
    }),
  );

  const [, startTransition] = useTransition();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [banner, setBanner] = useState<{ tone: "bad" | "warn"; text: string } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());

  const gridRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  // Set when a drag really starts, so the click the browser fires after the
  // pointer is released on the same element does not also open the drawer.
  const suppressClickRef = useRef(false);

  const now = new Date();
  const byId = new Map(shown.map((v) => [v.id, v]));

  function markPending(id: string, pending: boolean) {
    setPendingIds((prev) => {
      const next = new Set(prev);
      if (pending) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** Puts keyboard focus back on a card after a move re-parents it. */
  function refocus(visitId: string) {
    requestAnimationFrame(() => {
      gridRef.current?.querySelector<HTMLElement>(`[data-visit="${visitId}"]`)?.focus();
    });
  }

  function commit(move: Move, run: () => Promise<{ error?: string; warning?: string }>) {
    // A second nudge before the first lands is fine: it reads the optimistic
    // card, whose lock version was bumped with the first move, and Server
    // Actions run one after another, so it arrives carrying the version the
    // first write produced.
    setBanner(null);
    markPending(move.id, true);
    startTransition(async () => {
      applyMove(move);
      try {
        const result = await run();
        if (result.error) setBanner({ tone: "bad", text: result.error });
        else if (result.warning) setBanner({ tone: "warn", text: result.warning });
      } catch {
        setBanner({ tone: "bad", text: "That change didn't save. Check your connection and try again." });
      } finally {
        markPending(move.id, false);
      }
    });
  }

  /** Keeps a start time inside the board, so a card can never sit under the names column. */
  function clampStart(startMinute: number, durationMinutes: number): number {
    return Math.max(windowStart, Math.min(windowEnd - durationMinutes, startMinute));
  }

  function moveVisit(visit: BoardVisit, technicianId: string, date: string, startMinute: number) {
    if (visit.technicianId === technicianId && visit.scheduledDate === date && visit.startMinute === startMinute) return;
    commit({ type: "move", id: visit.id, technicianId, date, startMinute }, () =>
      scheduleVisit({ visitId: visit.id, technicianId, date, startMinute, lockVersion: visit.lockVersion }),
    );
  }

  /**
   * Writes a stretched card back. Both numbers go every time, so the one action
   * covers either edge and the server never has to guess which moved.
   */
  function resizeVisit(visit: BoardVisit, startMinute: number, durationMinutes: number) {
    if (durationMinutes === visit.durationMinutes && startMinute === visit.startMinute) return;
    commit({ type: "resize", id: visit.id, startMinute, durationMinutes }, () =>
      setVisitWindow(visit.id, { startMinute, durationMinutes }, visit.lockVersion),
    );
  }

  /** What the card will read as if it is dropped now, shown on the preview. */
  function describe(startMinute: number, durationMinutes: number): string {
    return `${minutesToLabel(startMinute)} – ${minutesToLabel(startMinute + durationMinutes)} · ${formatDuration(durationMinutes)}`;
  }

  /** Measured once when a drag is promoted, so no pointermove causes a reflow. */
  function measureZones(): Zone[] {
    const nodes = gridRef.current?.querySelectorAll<HTMLElement>("[data-zone]") ?? [];
    return Array.from(nodes).map((node) => ({
      technicianId: node.dataset.tech ?? "",
      date: node.dataset.date ?? "",
      rect: node.getBoundingClientRect(),
      readsTime: node.dataset.readsTime === "true",
    }));
  }

  function zoneAt(zones: Zone[], clientX: number, clientY: number): Zone | null {
    // Vertical hit first — rows never overlap — then horizontal, which only
    // matters in week view where a row is divided into day cells.
    const row = zones.filter((z) => clientY >= z.rect.top && clientY <= z.rect.bottom);
    if (!row.length) return null;
    return row.find((z) => clientX >= z.rect.left && clientX <= z.rect.right) ?? row[0];
  }

  function minuteAt(zone: Zone, clientX: number, grabOffsetPx: number, durationMinutes: number): number {
    const offset = clientX - zone.rect.left - grabOffsetPx;
    return clampStart(snapMinutes(windowStart + offset / pxPerMinute, SNAP_MINUTES), durationMinutes);
  }

  function onPointerDown(event: React.PointerEvent<HTMLElement>, visit: BoardVisit, mode: DragMode) {
    if (!canEdit || event.button !== 0) return;
    // A finished job's time is a record of what happened, not a plan.
    if (mode !== "move" && (visit.status === "completed" || visit.status === "cancelled")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      visitId: visit.id,
      mode,
      grabOffsetPx: mode === "move" ? event.clientX - rect.left : 0,
      originX: event.clientX,
      originY: event.clientY,
      // Not a drag yet: a tap has to stay a tap so it can open the drawer.
      started: false,
      durationMinutes: visit.durationMinutes,
      zones: [],
      technicianId: visit.technicianId ?? "",
      date: visit.scheduledDate ?? dates[0],
      startMinute: visit.startMinute ?? windowStart,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (!drag.started) {
      const moved = Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY);
      if (moved < DRAG_THRESHOLD_PX) return;
      drag.started = true;
      drag.zones = measureZones();
      suppressClickRef.current = true;
      setDraggingId(drag.visitId);
    }

    const visit = byId.get(drag.visitId);
    if (!visit) return;

    if (drag.mode !== "move") {
      const was = { start: visit.startMinute ?? windowStart, duration: visit.durationMinutes };
      const shifted = (event.clientX - drag.originX) / pxPerMinute;

      if (drag.mode === "resize-end") {
        drag.startMinute = was.start;
        drag.durationMinutes = Math.max(
          MIN_DURATION,
          Math.min(snapMinutes(was.duration + shifted, SNAP_MINUTES), MAX_DURATION, windowEnd - was.start),
        );
      } else {
        // The end stays put, so the start may not cross it, and cannot run off
        // the left of the board either.
        const endMinute = was.start + was.duration;
        const start = Math.max(
          windowStart,
          Math.min(snapMinutes(was.start + shifted, SNAP_MINUTES), endMinute - MIN_DURATION),
        );
        drag.startMinute = Math.max(start, endMinute - MAX_DURATION);
        drag.durationMinutes = endMinute - drag.startMinute;
      }

      const preview = previewRef.current;
      const zone = drag.zones.find((z) => z.technicianId === visit.technicianId && z.date === visit.scheduledDate);
      if (preview && zone) {
        preview.style.display = "block";
        preview.style.position = "fixed";
        preview.style.left = `${zone.rect.left + (drag.startMinute - windowStart) * pxPerMinute}px`;
        preview.style.top = `${zone.rect.top + 4}px`;
        preview.style.width = `${drag.durationMinutes * pxPerMinute}px`;
        preview.textContent = describe(drag.startMinute, drag.durationMinutes);
      }
      return;
    }

    const zone = zoneAt(drag.zones, event.clientX, event.clientY);
    if (!zone) return;
    drag.technicianId = zone.technicianId;
    drag.date = zone.date;

    if (zone.readsTime) {
      // Auto-scroll when dragging towards either edge of the visible board.
      // Scrolling moves every zone under the pointer, so they are measured
      // again afterwards: a time read off the old rectangles would be minutes
      // out for every pixel scrolled.
      const scroller = gridRef.current?.parentElement;
      if (scroller) {
        const view = scroller.getBoundingClientRect();
        const before = scroller.scrollLeft;
        if (event.clientX > view.right - EDGE_SCROLL_PX) scroller.scrollLeft += 12;
        else if (event.clientX < view.left + ROW_HEADER_PX + EDGE_SCROLL_PX) scroller.scrollLeft -= 12;
        if (scroller.scrollLeft !== before) drag.zones = measureZones();
      }
      const current = zoneAt(drag.zones, event.clientX, event.clientY) ?? zone;
      drag.startMinute = minuteAt(current, event.clientX, drag.grabOffsetPx, drag.durationMinutes);
    } else {
      const technician = technicians.find((t) => t.id === zone.technicianId);
      const cellVisits = shown
        .filter((v) => v.technicianId === zone.technicianId && v.scheduledDate === zone.date && v.id !== drag.visitId)
        .map<Slot>((v) => ({ startMinute: v.startMinute ?? 0, durationMinutes: v.durationMinutes }));
      drag.startMinute = nextFreeMinute(
        cellVisits,
        technician ?? { shiftStartMinute: 420, shiftEndMinute: 1020 },
        drag.durationMinutes,
      );
    }

    // The ghost and the drop preview are the only two nodes that move, and they
    // are written straight to the DOM: re-rendering sixty cards per pointermove
    // would make the board feel like treacle.
    const ghost = ghostRef.current;
    if (ghost) {
      ghost.style.display = "block";
      ghost.style.left = `${event.clientX - drag.grabOffsetPx}px`;
      ghost.style.top = `${event.clientY - 14}px`;
      ghost.style.width = `${drag.durationMinutes * pxPerMinute}px`;
    }
    const preview = previewRef.current;
    const previewZone = zoneAt(drag.zones, event.clientX, event.clientY) ?? zone;
    if (preview) {
      preview.style.display = "block";
      preview.style.position = "fixed";
      preview.style.top = `${previewZone.rect.top + 4}px`;
      preview.style.width = `${drag.durationMinutes * pxPerMinute}px`;
      preview.style.left = previewZone.readsTime
        ? `${previewZone.rect.left + (drag.startMinute - windowStart) * pxPerMinute}px`
        : `${previewZone.rect.left + 2}px`;
      preview.textContent = previewZone.readsTime ? describe(drag.startMinute, drag.durationMinutes) : "";
    }
  }

  function endDrag(event: React.PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (ghostRef.current) ghostRef.current.style.display = "none";
    if (previewRef.current) {
      previewRef.current.style.display = "none";
      previewRef.current.textContent = "";
    }
    setDraggingId(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.started) return;

    const visit = byId.get(drag.visitId);
    if (!visit) return;
    if (drag.mode !== "move") resizeVisit(visit, drag.startMinute, drag.durationMinutes);
    else if (drag.technicianId) moveVisit(visit, drag.technicianId, drag.date, drag.startMinute);
  }

  function cancelDrag() {
    dragRef.current = null;
    if (ghostRef.current) ghostRef.current.style.display = "none";
    if (previewRef.current) {
      previewRef.current.style.display = "none";
      previewRef.current.textContent = "";
    }
    setDraggingId(null);
  }

  /**
   * Keyboard equivalent of dragging. aria-grabbed is deprecated and does nothing
   * useful, so the card is a button and the arrow keys nudge it: left and right
   * move it in time (a day at a time in week view), up and down change the
   * technician, plus and minus change how long it takes.
   */
  function onKeyDown(event: React.KeyboardEvent, visit: BoardVisit) {
    if (!canEdit || visit.startMinute === null || !visit.technicianId) return;
    const step = event.shiftKey ? 60 : SNAP_MINUTES;
    const index = technicians.findIndex((t) => t.id === visit.technicianId);
    const date = visit.scheduledDate ?? dates[0];

    if (event.key === "Escape") {
      cancelDrag();
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      if (view === "week") {
        const target = dates[dates.indexOf(date) + direction];
        if (target) moveVisit(visit, visit.technicianId, target, visit.startMinute);
      } else {
        const next = clampStart(snapMinutes(visit.startMinute + direction * step, SNAP_MINUTES), visit.durationMinutes);
        moveVisit(visit, visit.technicianId, date, next);
      }
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const target = technicians[index + (event.key === "ArrowUp" ? -1 : 1)];
      if (target) {
        moveVisit(visit, target.id, date, visit.startMinute);
        // The card re-renders under another row, which drops focus unless it
        // is put back deliberately.
        refocus(visit.id);
      }
      return;
    }
    if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault();
      const delta = event.key === "-" ? -SNAP_MINUTES : SNAP_MINUTES;
      const longer = Math.max(MIN_DURATION, Math.min(MAX_DURATION, visit.durationMinutes + delta));
      resizeVisit(visit, visit.startMinute, Math.min(longer, windowEnd - visit.startMinute));
    }
  }

  /** Opens the detail drawer, keeping the date and view the dispatcher is on. */
  function openVisit(visitId: string) {
    // The browser fires click on the element that held pointer capture even
    // when the pointer travelled across the board first; a drop is not a tap.
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    const params = new URLSearchParams(searchParams.toString());
    params.set("visit", visitId);
    router.push(`/dispatch?${params.toString()}`, { scroll: false });
  }

  const dragging = draggingId ? byId.get(draggingId) : null;
  const hours: number[] = [];
  for (let m = windowStart; m <= windowEnd; m += 60) hours.push(m);
  const widthPx = (windowEnd - windowStart) * pxPerMinute;

  return (
    <>
      {banner && (
        <div
          role={banner.tone === "bad" ? "alert" : "status"}
          className={cx("mb-3 rounded-md px-3 py-2 text-sm", banner.tone === "bad" ? "bg-bad-pale text-bad" : "bg-warn-pale text-warn")}
        >
          {banner.text}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <div
          ref={gridRef}
          className="board-grid min-w-fit"
          style={
            {
              "--px-per-minute": pxPerMinute,
              "--window-start": windowStart,
              "--lane-h": `${LANE_HEIGHT}px`,
            } as React.CSSProperties
          }
        >
          {/* Time axis (day) or day headings (week). Static: no state, no nodes per tick. */}
          <div className="sticky top-0 z-10 flex border-b border-line bg-surface">
            <div className="w-[150px] shrink-0 border-r border-line px-3 py-2 text-xs font-semibold text-ink-soft">
              {technicians.length} {technicians.length === 1 ? "technician" : "technicians"}
            </div>
            {view === "day" ? (
              <div className="relative shrink-0" style={{ width: widthPx }}>
                {hours.map((m) => (
                  <span
                    key={m}
                    className="absolute top-1 whitespace-nowrap border-l border-line pl-1 text-[11px] text-ink-soft"
                    style={{ left: (m - windowStart) * pxPerMinute, height: "calc(100% - 4px)" }}
                  >
                    {minutesToLabel(m)}
                  </span>
                ))}
              </div>
            ) : (
              <div className="flex shrink-0">
                {dates.map((d) => (
                  <div
                    key={d}
                    className={cx(
                      "w-[128px] shrink-0 border-l border-line px-2 py-2 text-[11px]",
                      d === today ? "font-semibold text-brand-deep" : "text-ink-soft",
                    )}
                  >
                    {new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric" })}
                  </div>
                ))}
              </div>
            )}
          </div>

          {technicians.map((technician) =>
            view === "day" ? (
              <DayRow
                key={technician.id}
                technician={technician}
                date={dates[0]}
                visits={shown.filter((v) => v.technicianId === technician.id && v.scheduledDate === dates[0])}
                widthPx={widthPx}
                windowStart={windowStart}
                pxPerMinute={pxPerMinute}
                now={now}
                canEdit={canEdit}
                draggingId={draggingId}
                pendingIds={pendingIds}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onKeyDown={onKeyDown}
                onOpen={openVisit}
              />
            ) : (
              <WeekRow
                key={technician.id}
                technician={technician}
                dates={dates}
                visits={shown.filter((v) => v.technicianId === technician.id)}
                today={today}
                now={now}
                draggingId={draggingId}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onKeyDown={onKeyDown}
                onOpen={openVisit}
              />
            ),
          )}

          {technicians.length === 0 && (
            <p className="px-4 py-8 text-center text-sm text-ink-soft">
              No technicians are available for scheduling.{" "}
              <Link href="/settings/technicians" className="link">
                Add one
              </Link>
              .
            </p>
          )}

          {/* Inside the scrolling grid, so it stays over the right hour when
              the board is scrolled sideways. */}
          {view === "day" && dates[0] === today && (
            <NowLine
              windowStart={windowStart}
              windowEnd={windowEnd}
              pxPerMinute={pxPerMinute}
              leftOffsetPx={ROW_HEADER_PX}
              timeZone={timeZone}
            />
          )}
        </div>
      </div>

      {/* One ghost and one drop preview for the whole board, moved imperatively. */}
      <div ref={ghostRef} className="board-ghost" style={{ display: "none" }} aria-hidden="true">
        {dragging && (
          <div className={cx(cardClasses(dragging, false), "!static !h-auto !w-full")}>
            <VisitCardBody visit={dragging} />
          </div>
        )}
      </div>
      <div ref={previewRef} className="board-preview" style={{ display: "none" }} aria-hidden="true" />
    </>
  );
}

function DayRow({
  technician,
  date,
  visits,
  widthPx,
  windowStart,
  pxPerMinute,
  now,
  canEdit,
  draggingId,
  pendingIds,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onKeyDown,
  onOpen,
}: {
  technician: BoardTechnician;
  date: string;
  visits: BoardVisit[];
  widthPx: number;
  windowStart: number;
  pxPerMinute: number;
  now: Date;
  canEdit: boolean;
  draggingId: string | null;
  pendingIds: Set<string>;
  onPointerDown: (e: React.PointerEvent<HTMLElement>, v: BoardVisit, mode: DragMode) => void;
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
  onKeyDown: (e: React.KeyboardEvent, v: BoardVisit) => void;
  onOpen: (visitId: string) => void;
}) {
  const slots: Slot[] = visits.map((v) => ({ startMinute: v.startMinute ?? 0, durationMinutes: v.durationMinutes }));
  const { lanes, laneCount } = layoutLanes(slots);
  const clashing = overlappingIndexes(slots);
  const booked = bookedMinutes(slots);
  const pct = loadPct(booked, technician.capacityMinutesPerDay);

  return (
    <div className="flex">
      <div className="w-[150px] shrink-0 border-r border-t border-line px-3 py-2">
        <div className="truncate text-sm font-medium text-ink">{technician.displayName}</div>
        <div className="mt-0.5 flex items-center gap-1 text-[10px] text-ink-faint">
          {technician.tradeCodes.slice(0, 3).map((c) => (
            <span key={c} className="chip">
              {c}
            </span>
          ))}
          {clashing.size > 0 && <span className="text-bad">overlap</span>}
        </div>
        <div className="mt-1.5 load-bar" title={`${formatDuration(booked)} of ${formatDuration(technician.capacityMinutesPerDay)}`}>
          <span
            className={cx(
              loadBarClass(pct),
            )}
            style={{ width: `${Math.min(100, pct)}%` }}
          />
        </div>
      </div>

      <div
        className="board-row shrink-0"
        data-zone="1"
        data-tech={technician.id}
        data-date={date}
        data-reads-time="true"
        data-lanes={laneCount}
        style={{ width: widthPx, height: laneCount * LANE_HEIGHT }}
      >
        {visits.map((visit, index) => {
          const overdue = isVisitOverdue(visit, now);
          return (
            <button
              key={visit.id}
              type="button"
              className={cardClasses(visit, overdue)}
              style={
                {
                  "--start": visit.startMinute ?? windowStart,
                  "--dur": visit.durationMinutes,
                  "--lane": lanes[index],
                } as React.CSSProperties
              }
              data-visit={visit.id}
              data-start-minute={visit.startMinute ?? ""}
              data-duration-minutes={visit.durationMinutes}
              data-dragging={draggingId === visit.id}
              data-pending={pendingIds.has(visit.id)}
              title={visitTitle(visit)}
              onPointerDown={(e) => onPointerDown(e, visit, "move")}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onKeyDown={(e) => onKeyDown(e, visit)}
              // A tap opens the drawer; onOpen ignores the click a drop leaves behind.
              onClick={() => onOpen(visit.id)}
            >
              <VisitCardBody visit={visit} overdue={overdue} overlapping={clashing.has(index)} compact={visit.durationMinutes * pxPerMinute < 70} />
              {canEdit && visit.status !== "completed" && visit.status !== "cancelled" && (
                <>
                  {/* One handle per edge. Hidden until the card is hovered or
                      focused, so sixty cards do not look like a row of
                      brackets, but always a real target: 10px, and wider still
                      on a touchscreen where there is no hover to reveal it. */}
                  <span
                    className="board-grip board-grip-start"
                    data-grip="start"
                    title="Drag to change when this starts"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onPointerDown(e, visit, "resize-start");
                    }}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerCancel={onPointerUp}
                    aria-hidden="true"
                  />
                  <span
                    className="board-grip board-grip-end"
                    data-grip="end"
                    title="Drag to change how long this takes"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onPointerDown(e, visit, "resize-end");
                    }}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerCancel={onPointerUp}
                    aria-hidden="true"
                  />
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function WeekRow({
  technician,
  dates,
  visits,
  today,
  now,
  draggingId,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onKeyDown,
  onOpen,
}: {
  technician: BoardTechnician;
  dates: string[];
  visits: BoardVisit[];
  today: string;
  now: Date;
  draggingId: string | null;
  onPointerDown: (e: React.PointerEvent<HTMLElement>, v: BoardVisit, mode: DragMode) => void;
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
  onKeyDown: (e: React.KeyboardEvent, v: BoardVisit) => void;
  onOpen: (visitId: string) => void;
}) {
  return (
    <div className="flex">
      <div className="w-[150px] shrink-0 border-r border-t border-line px-3 py-2">
        <div className="truncate text-sm font-medium text-ink">{technician.displayName}</div>
        <div className="mt-0.5 flex gap-1">
          {technician.tradeCodes.slice(0, 3).map((c) => (
            <span key={c} className="chip">
              {c}
            </span>
          ))}
        </div>
      </div>
      {dates.map((date) => {
        const dayVisits = visits.filter((v) => v.scheduledDate === date);
        const slots: Slot[] = dayVisits.map((v) => ({ startMinute: v.startMinute ?? 0, durationMinutes: v.durationMinutes }));
        const pct = loadPct(bookedMinutes(slots), technician.capacityMinutesPerDay);
        return (
          <div
            key={date}
            className={cx(
              "flex w-[128px] shrink-0 flex-col gap-1 border-l border-t border-line p-1.5",
              date === today && "bg-brand-pale/40",
            )}
            data-zone="1"
            data-tech={technician.id}
            data-date={date}
            data-reads-time="false"
            style={{ minHeight: LANE_HEIGHT * 2 }}
          >
            {dayVisits.slice(0, 3).map((visit) => (
              <button
                key={visit.id}
                type="button"
                className={cx(cardClasses(visit, isVisitOverdue(visit, now)), "!static !h-auto !w-full")}
                data-visit={visit.id}
                data-dragging={draggingId === visit.id}
                title={visitTitle(visit)}
                onPointerDown={(e) => onPointerDown(e, visit, "move")}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onKeyDown={(e) => onKeyDown(e, visit)}
                onClick={() => onOpen(visit.id)}
              >
                <span className="flex items-center gap-1 text-[10px]">
                  <span className="shrink-0 font-semibold">
                    {visit.startMinute !== null ? minutesToLabel(visit.startMinute).replace(":00", "") : "—"}
                  </span>
                  <span className="truncate">{visit.customerName ?? initialsOf(visit.title)}</span>
                </span>
              </button>
            ))}
            {dayVisits.length > 3 && (
              <Link href={`/dispatch?date=${date}&view=day`} className="text-[10px] text-ink-soft hover:underline">
                +{dayVisits.length - 3} more
              </Link>
            )}
            <div className="mt-auto load-bar" title={`${pct}% booked`}>
              <span
                className={cx(loadBarClass(pct))}
                style={{ width: `${Math.min(100, pct)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
