import Link from "next/link";
import { SubmitButton } from "@/components/forms";
import { Badge, cx } from "@/components/ui";
import { formatDate, formatTimestamp } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { minutesToTimeInput } from "@/lib/domain/schedule";
import {
  canHold,
  HOLD_REASON_LABEL,
  HOLD_REASONS,
  isHeld,
  isOnTechniciansPhone,
  VISIT_STATUS_LABEL,
  VISIT_STATUS_TONE,
} from "@/lib/domain/visits";
import { PRIORITY_LABEL, PRIORITY_TONE } from "@/lib/domain/work-orders";
import type { BoardTechnician, BoardVisit } from "@/lib/fsm/board";
import {
  assignVisitForm,
  cancelVisitForm,
  dispatchVisitForm,
  holdVisit,
  recallVisitForm,
  releaseVisit,
  unassignVisitForm,
} from "./actions";

/**
 * The detail panel. Rendered on the server from ?visit=<id>, with real forms
 * rather than client-side handlers, so assigning a job works with JavaScript
 * switched off and is reachable by keyboard and screen reader without any of the
 * drag machinery.
 */
export function VisitDrawer({
  visit,
  technicians,
  date,
  today,
  backHref,
  canEdit,
}: {
  visit: BoardVisit;
  technicians: BoardTechnician[];
  date: string;
  today: string;
  backHref: string;
  canEdit: boolean;
}) {
  const scheduled = visit.technicianId !== null && visit.scheduledDate !== null;
  const movable = visit.status === "unassigned" || visit.status === "scheduled" || visit.status === "dispatched";
  const onPhone = isOnTechniciansPhone(visit, today);
  const held = isHeld(visit);
  const technicianName = technicians.find((t) => t.id === visit.technicianId)?.displayName;

  return (
    <aside className="card mb-4" aria-label={`Visit detail for ${visit.number}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight text-ink">
            <Link href={`/work-orders/${visit.workOrderId}`} className="link">
              {visit.number}
            </Link>{" "}
            — {visit.title}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
            <Badge tone={VISIT_STATUS_TONE[visit.status]}>{VISIT_STATUS_LABEL[visit.status]}</Badge>
            <Badge tone={PRIORITY_TONE[visit.priority]}>{PRIORITY_LABEL[visit.priority]}</Badge>
            {visit.tradeCode && <Badge tone="blue">{visit.tradeCode}</Badge>}
            <span>Visit {visit.seq}</span>
          </p>
          {scheduled && (
            <p className={cx("mt-1.5 text-xs", onPhone ? "text-ok" : held ? "text-warn" : "text-ink-faint")}>
              {held
                ? `On hold — ${HOLD_REASON_LABEL[visit.holdReason ?? "other"]}. Off ${technicianName ?? "the technician"}'s queue until released.`
                : onPhone
                  ? `On ${technicianName ?? "the technician"}'s phone now`
                  : `Not on ${technicianName ?? "the technician"}'s phone yet — it lands on the morning of ${formatDate(visit.scheduledDate as string)}`}
            </p>
          )}
          {held && visit.holdNote && <p className="mt-0.5 text-xs text-ink-soft">{visit.holdNote}</p>}
        </div>
        <Link href={backHref} className="btn btn-secondary">
          Close
        </Link>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-ink-soft">Customer</dt>
          <dd>
            {visit.customerId && visit.customerName ? (
              <Link href={`/customers/${visit.customerId}`} className="link">
                {visit.customerName}
              </Link>
            ) : (
              "In-house"
            )}
          </dd>
          <dt className="text-ink-soft">Site</dt>
          <dd>{visit.siteName ?? "—"}</dd>
          {visit.siteAddress && (
            <>
              <dt className="text-ink-soft">Address</dt>
              <dd>{visit.siteAddress}</dd>
            </>
          )}
          <dt className="text-ink-soft">Equipment</dt>
          <dd>{visit.assetName ?? "—"}</dd>
          <dt className="text-ink-soft">Promised</dt>
          <dd>{visit.promisedBy ? formatTimestamp(visit.promisedBy) : "—"}</dd>
          <dt className="text-ink-soft">Opened</dt>
          <dd>{formatDate(visit.openedOn)}</dd>
        </dl>

        {canEdit && (
          <div className="space-y-3">
            {movable ? (
            <form action={assignVisitForm.bind(null, visit.id)} className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="label" htmlFor="drawer-tech">
                  Technician
                  <select
                    id="drawer-tech"
                    name="technicianId"
                    className="input mt-1"
                    defaultValue={visit.technicianId ?? ""}
                    required
                  >
                    <option value="">Choose…</option>
                    {technicians.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.displayName}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="label" htmlFor="drawer-date">
                  Date
                  <input
                    id="drawer-date"
                    name="date"
                    type="date"
                    className="input mt-1"
                    defaultValue={visit.scheduledDate ?? date}
                    required
                  />
                </label>
                <label className="label" htmlFor="drawer-time">
                  Start
                  <input
                    id="drawer-time"
                    name="time"
                    type="time"
                    step={900}
                    className="input mt-1"
                    defaultValue={minutesToTimeInput(visit.startMinute ?? 480)}
                    required
                  />
                </label>
                <label className="label" htmlFor="drawer-hours">
                  Hours
                  <input
                    id="drawer-hours"
                    name="durationHours"
                    inputMode="decimal"
                    className="input mt-1"
                    defaultValue={String(visit.durationMinutes / 60)}
                  />
                </label>
              </div>
              <SubmitButton pendingText="Saving…">{scheduled ? "Move job" : "Schedule job"}</SubmitButton>
            </form>
            ) : (
              // The same rule scheduleVisit enforces, said up front instead of
              // discovered as a refused form post: once the technician has
              // picked the job up, or finished it, its slot is history.
              <p className="rounded-md bg-paper px-3 py-2 text-xs text-ink-soft">
                {visit.status === "completed" || visit.status === "cancelled"
                  ? "This visit is finished and can't be moved. Add another visit to the work order to book more time."
                  : `${technicianName ?? "The technician"} has already picked this job up, so it can't be moved. Cancel it or add another visit instead.`}
              </p>
            )}

            {/* Parking a job, which is not the same as cancelling it: the work
                is still going to happen and the time already logged still
                counts, it just cannot move yet.

                The state is stated before any control, and the reasons stay
                folded away until asked for. A reason sitting pre-selected in
                an open dropdown reads like a status, which made every job on
                the board look as though it were on hold. */}
            {held ? (
              <div className="space-y-2 border-t border-line pt-3">
                <p className="text-xs text-warn">
                  <span className="font-semibold">On hold</span> — {HOLD_REASON_LABEL[visit.holdReason ?? "other"]}
                </p>
                <form action={releaseVisit.bind(null, visit.id)}>
                  <SubmitButton variant="success">Put back on the queue</SubmitButton>
                </form>
              </div>
            ) : (
              canHold(visit) && (
                <details className="border-t border-line pt-3">
                  <summary className="cursor-pointer text-xs text-ink-soft">
                    <span className="font-semibold text-ink">Not on hold</span> — put it on hold
                  </summary>
                  <form action={holdVisit.bind(null, visit.id)} className="mt-2 space-y-2">
                    <label className="label" htmlFor="hold-reason">
                      What is it waiting on?
                      <select id="hold-reason" name="reason" className="input mt-1" defaultValue="" required>
                        <option value="">Choose a reason…</option>
                        {HOLD_REASONS.map((r) => (
                          <option key={r} value={r}>
                            {HOLD_REASON_LABEL[r]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <input name="note" className="input" placeholder="Anything worth noting (optional)" aria-label="Hold note" />
                    <SubmitButton variant="secondary">Take off the technician&apos;s queue</SubmitButton>
                  </form>
                </details>
              )
            )}

            <div className="flex flex-wrap gap-2 border-t border-line pt-3">
              {visit.status === "scheduled" && (
                <form action={dispatchVisitForm.bind(null, visit.id, visit.lockVersion)}>
                  <SubmitButton variant="success">Send to technician</SubmitButton>
                </form>
              )}
              {visit.status === "dispatched" && (
                <form action={recallVisitForm.bind(null, visit.id, visit.lockVersion)}>
                  <SubmitButton variant="secondary">Recall</SubmitButton>
                </form>
              )}
              {scheduled && visit.status !== "completed" && visit.status !== "cancelled" && (
                <form action={unassignVisitForm.bind(null, visit.id, visit.lockVersion)}>
                  <SubmitButton variant="secondary">Back to backlog</SubmitButton>
                </form>
              )}
              {visit.status !== "completed" && visit.status !== "cancelled" && (
                <form action={cancelVisitForm.bind(null, visit.id, visit.lockVersion)}>
                  <SubmitButton variant="danger" confirm="Cancel this visit?">
                    Cancel visit
                  </SubmitButton>
                </form>
              )}
            </div>

            {visit.nteCents != null && (
              <p className="text-xs text-ink-soft">Not to exceed {formatMoney(visit.nteCents)}</p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
