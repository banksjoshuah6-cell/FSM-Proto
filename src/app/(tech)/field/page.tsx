import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { cx, TONE_CHIP } from "@/components/ui";
import { getFieldContext } from "@/lib/dal";
import { formatDate, todayIso } from "@/lib/domain/dates";
import { formatDuration, minutesToLabel } from "@/lib/domain/schedule";
import { primaryTechnicianAction, VISIT_STATUS_LABEL, VISIT_STATUS_TONE } from "@/lib/domain/visits";
import { carriedOver, loadTechnicianDay, type FieldVisit } from "@/lib/fsm/field";

export const metadata: Metadata = { title: "Today · Brazely Field" };

export default async function MyDayPage() {
  const { ctx, technician } = await getFieldContext();

  if (!technician) {
    return (
      <>
        <h1 className="mb-3 text-xl font-semibold tracking-tight text-ink">Hello, {ctx.userName}</h1>
        <div className="card text-sm text-ink-soft">
          You can sign in, but nobody has set you up as a technician yet, so there is nothing to show. Ask your
          dispatcher to add you under Settings → Technicians and link this account.
        </div>
      </>
    );
  }

  const today = todayIso();
  const all = await loadTechnicianDay(await getDb(), ctx.orgId, technician.id, today);
  const overdue = carriedOver(all, today);
  const todayVisits = all.filter((v) => v.scheduledDate === today);
  // Something already under way comes first, wherever it is from; otherwise
  // today's next appointment, and a carried-over job only when today is clear.
  // A week-old job nobody started must not sit above this morning's 8 o'clock.
  const underWay = (v: FieldVisit) => v.status === "traveling" || v.status === "on_site" || v.status === "paused";
  const workable = (v: FieldVisit) => primaryTechnicianAction(v.status) !== null;
  const nextUp = all.find(underWay) ?? todayVisits.find(workable) ?? overdue.find(workable) ?? null;
  const done = todayVisits.filter((v) => v.status === "completed").length;

  return (
    <>
      <header className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight text-ink">{technician.displayName}</h1>
        <p className="text-sm text-ink-soft">
          {formatDate(today)} ·{" "}
          {todayVisits.length === 0
            ? "nothing booked"
            : `${todayVisits.length} ${todayVisits.length === 1 ? "job" : "jobs"}${done ? `, ${done} done` : ""}`}
        </p>
      </header>

      {nextUp && <NextUp visit={nextUp} />}

      {overdue.length > 0 && (
        <section className="mb-4">
          <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-warn">
            Still to finish from before today
          </h2>
          <ul className="space-y-2">
            {overdue.map((visit) => (
              <JobRow key={visit.id} visit={visit} showDate />
            ))}
          </ul>
        </section>
      )}

      {todayVisits.length === 0 ? (
        <div className="card text-center">
          <p className="font-medium text-ink">Nothing booked today</p>
          <p className="mt-1 text-sm text-ink-soft">
            Jobs appear here as soon as dispatch puts them on today&apos;s board.
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {todayVisits.map((visit) => (
            <JobRow key={visit.id} visit={visit} />
          ))}
        </ul>
      )}
    </>
  );
}

function JobRow({ visit, showDate = false }: { visit: FieldVisit; showDate?: boolean }) {
  return (
    <li>
      <Link href={`/field/jobs/${visit.id}`} className="card block active:bg-paper">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-ink">{visit.customerName ?? "In-house"}</div>
            <div className="truncate text-sm text-ink-soft">{visit.siteName ?? visit.title}</div>
          </div>
          <span
            className={cx("shrink-0 rounded px-2 py-0.5 text-[11px] font-medium", TONE_CHIP[VISIT_STATUS_TONE[visit.status]])}
          >
            {VISIT_STATUS_LABEL[visit.status]}
          </span>
        </div>
        <div className="mt-2 flex items-center gap-3 text-xs text-ink-soft">
          <span className="font-medium text-ink">
            {showDate && visit.scheduledDate
              ? formatDate(visit.scheduledDate)
              : visit.startMinute !== null
                ? minutesToLabel(visit.startMinute)
                : "Any time"}
          </span>
          {!showDate && visit.arrivalWindowMinutes > 0 && visit.startMinute !== null && (
            <span>within {formatDuration(visit.arrivalWindowMinutes)}</span>
          )}
          <span className="ml-auto">{formatDuration(visit.durationMinutes)}</span>
        </div>
        {visit.title && visit.siteName && <p className="mt-1.5 line-clamp-2 text-xs text-ink-faint">{visit.title}</p>}
      </Link>
    </li>
  );
}

/** The one job to deal with next, with the single action that moves it along. */
function NextUp({ visit }: { visit: FieldVisit }) {
  const action = primaryTechnicianAction(visit.status);
  if (!action) return null;

  return (
    <section className="card mb-4 border-brand bg-brand-pale/40" aria-label="Next up">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-brand-deep">Next up</p>
      <p className="mt-1 text-sm font-semibold text-ink">{visit.customerName ?? "In-house"}</p>
      <p className="text-sm text-ink-soft">{visit.siteName ?? visit.title}</p>
      {visit.siteAddress && (
        <a
          href={`https://maps.google.com/?q=${encodeURIComponent(visit.siteAddress)}`}
          className="mt-1 inline-flex items-center gap-1 text-xs text-brand-deep underline"
        >
          <Icon name="truck" size={13} /> {visit.siteAddress}
        </a>
      )}
      <Link href={`/field/jobs/${visit.id}`} className="btn btn-primary mt-3 min-h-[56px] w-full text-base">
        {action.label}
      </Link>
    </section>
  );
}
