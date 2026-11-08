import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { Badge, Card, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { addDays, APP_TIME_ZONE, formatDate, isIsoDate, todayIso } from "@/lib/domain/dates";
import { boardWindow, formatDuration, minutesToLabel } from "@/lib/domain/schedule";
import { VISIT_STATUS_LABEL, VISIT_STATUS_TONE } from "@/lib/domain/visits";
import { compareBacklog, PRIORITY_LABEL, PRIORITY_TONE } from "@/lib/domain/work-orders";
import { getBoardVisit, loadBoard } from "@/lib/fsm/board";
import { isUuid } from "@/lib/validation";
import { BoardGrid } from "./board-grid";
import { BoardThemeScript, BoardThemeToggle } from "./board-theme";
import { VisitDrawer } from "./visit-drawer";

export const metadata: Metadata = { title: "Dispatch · Brazely" };

/** Pixels per minute. 1.6 makes a 10-hour day about 960px, which fits a laptop. */
const PX_PER_MINUTE = 1.6;

/** Monday of the week containing this date. */
function weekStart(iso: string): string {
  const day = new Date(`${iso}T12:00:00`).getDay();
  return addDays(iso, day === 0 ? -6 : 1 - day);
}

export default async function DispatchPage(props: PageProps<"/dispatch">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;

  const today = todayIso();
  const date = typeof sp.date === "string" && isIsoDate(sp.date) ? sp.date : today;
  const view = sp.view === "week" ? "week" : "day";
  const openVisitId = typeof sp.visit === "string" && isUuid(sp.visit) ? sp.visit : null;

  const dates = view === "week" ? Array.from({ length: 7 }, (_, i) => addDays(weekStart(date), i)) : [date];
  const db = await getDb();
  const [board, openVisit] = await Promise.all([
    loadBoard(db, ctx.orgId, dates[0], dates[dates.length - 1]),
    openVisitId ? getBoardVisit(db, ctx.orgId, openVisitId) : Promise.resolve(null),
  ]);

  const canEdit = can(ctx, "manager");
  const { startMinute: windowStart, endMinute: windowEnd } = boardWindow(
    board.technicians,
    board.scheduled
      .filter((v) => v.scheduledDate === date && v.startMinute !== null)
      .map((v) => ({ startMinute: v.startMinute as number, durationMinutes: v.durationMinutes })),
  );

  const params = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    const merged = { date, view, ...changes };
    for (const [key, value] of Object.entries(merged)) if (value) next.set(key, value);
    return `/dispatch?${next.toString()}`;
  };

  const backlog = [...board.backlog].sort(compareBacklog);
  const review = board.scheduled.filter((v) => v.needsReview);

  return (
    // The board, its rail and its drawer are one surface, so the theme wraps
    // all three. data-theme is set here rather than toggled in React so the
    // board is already dark on first paint instead of flashing light.
    // The negative margins cancel the app layout's own padding on all four
    // sides, so the console runs edge to edge; without the vertical pair there
    // is a strip of bone above the board that reads as a rendering fault.
    <div
      data-board
      data-theme="dark"
      className="-mx-4 -my-6 min-h-screen bg-paper px-4 py-6 text-ink md:-mx-8 md:-my-8 md:px-8 md:py-8"
    >
      <BoardThemeScript />
      <PageHeader
        title="Dispatch"
        subtitle={
          view === "week"
            ? `Week of ${formatDate(dates[0])}`
            : `${formatDate(date)}${date === today ? " · today" : ""}`
        }
        actions={
          <>
            <Link href={params({ date: addDays(date, view === "week" ? -7 : -1) })} className="btn btn-secondary" aria-label="Previous">
              ‹
            </Link>
            <Link href={params({ date: today })} className="btn btn-secondary">
              Today
            </Link>
            <Link href={params({ date: addDays(date, view === "week" ? 7 : 1) })} className="btn btn-secondary" aria-label="Next">
              ›
            </Link>
            <Link href={params({ view: view === "day" ? "week" : "day" })} className="btn btn-secondary">
              <Icon name="calendar" size={14} /> {view === "day" ? "Week" : "Day"}
            </Link>
            <BoardThemeToggle />
            {canEdit && (
              <Link href="/work-orders/new" className="btn btn-primary">
                <Icon name="plus" size={14} /> New work order
              </Link>
            )}
          </>
        }
      />

      {review.length > 0 && (
        <div className="mb-4 rounded-md bg-bad-pale px-3 py-2 text-sm text-bad">
          Work was logged on {review.length === 1 ? "a visit" : `${review.length} visits`} after dispatch cancelled{" "}
          {review.length === 1 ? "it" : "them"}.{" "}
          {review.map((v, i) => (
            <span key={v.id}>
              {i > 0 && ", "}
              <Link href={`/work-orders/${v.workOrderId}`} className="font-semibold underline">
                {v.number}
              </Link>
            </span>
          ))}
        </div>
      )}

      {openVisit && (
        <VisitDrawer
          visit={openVisit}
          technicians={board.technicians}
          date={date}
          today={today}
          backHref={params({ visit: undefined })}
          canEdit={canEdit}
        />
      )}

      <div className="flex flex-col gap-4 lg:flex-row-reverse lg:items-start">
        <div className="min-w-0 flex-1">
          <BoardGrid
            view={view}
            dates={dates}
            technicians={board.technicians}
            visits={board.scheduled}
            windowStart={windowStart}
            windowEnd={windowEnd}
            pxPerMinute={PX_PER_MINUTE}
            canEdit={canEdit}
            today={today}
            timeZone={APP_TIME_ZONE}
          />
          <p className="mt-2 text-xs text-ink-soft">
            {view === "day"
              ? `${minutesToLabel(windowStart)} to ${minutesToLabel(windowEnd)}. Drag a card to move it, drag its right edge to change how long it takes, or use the arrow keys (+ and − change the length).`
              : "Each cell shows up to three jobs and how booked that day is. Arrow keys move a focused job between days and technicians. Switch to Day for exact times."}
          </p>
        </div>

        <Card title={`Backlog (${backlog.length})`} className="lg:w-[280px] lg:shrink-0">
          {backlog.length === 0 ? (
            <p className="text-sm text-ink-soft">Nothing waiting to be scheduled.</p>
          ) : (
            <ul className="space-y-2">
              {backlog.map((visit) => (
                <li key={visit.id}>
                  <Link
                    href={params({ visit: visit.id })}
                    className="block rounded-md border border-line bg-surface px-2.5 py-2 text-xs hover:border-brand"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-ink">{visit.customerName ?? "In-house"}</span>
                      <Badge tone={PRIORITY_TONE[visit.priority]}>{PRIORITY_LABEL[visit.priority]}</Badge>
                    </span>
                    <span className="mt-0.5 block truncate text-ink-soft">{visit.siteName ?? visit.title}</span>
                    <span className="mt-0.5 flex items-center justify-between gap-2 text-ink-faint">
                      <span className="truncate">
                        {visit.number}
                        {visit.tradeCode && ` · ${visit.tradeCode}`}
                      </span>
                      <span className="shrink-0">{formatDuration(visit.durationMinutes)}</span>
                    </span>
                    {visit.scheduledDate && (
                      <span className="mt-0.5 block text-ink-faint">
                        Dated {formatDate(visit.scheduledDate)}, no technician
                      </span>
                    )}
                    {visit.status !== "unassigned" && (
                      <span className="mt-1 block">
                        <Badge tone={VISIT_STATUS_TONE[visit.status]}>{VISIT_STATUS_LABEL[visit.status]}</Badge>
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-ink-soft">
            Open a job to give it a technician and a time, then send it to their app.
          </p>
        </Card>
      </div>
    </div>
  );
}
