import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatDate, formatTimestamp } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { formatDuration, minutesToLabel } from "@/lib/domain/schedule";
import { VISIT_STATUS_LABEL, VISIT_STATUS_TONE } from "@/lib/domain/visits";
import {
  isOverdue,
  PRIORITY_LABEL,
  PRIORITY_TONE,
  WORK_ORDER_STATUS_LABEL,
  WORK_ORDER_STATUS_TONE,
} from "@/lib/domain/work-orders";
import { getWorkOrder } from "@/lib/fsm/queries";
import { loadWorkOrderTimeline } from "@/lib/fsm/timeline";
import { JobTimeline } from "@/components/job-timeline";
import { CommentForm } from "./comment-form";
import { isUuid } from "@/lib/validation";
import { addVisit, addWorkOrderComment, cancelWorkOrder, clearNeedsReview, setCommentVisibility } from "../actions";

export const metadata: Metadata = { title: "Work order · Brazely" };

export default async function WorkOrderPage(props: PageProps<"/work-orders/[id]">) {
  const ctx = await requireOfficeUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();

  const db = await getDb();
  const workOrder = await getWorkOrder(db, ctx.orgId, id);
  if (!workOrder) notFound();
  // The office sees every comment, so no filtering here.
  const timeline = await loadWorkOrderTimeline(db, ctx.orgId, id);

  const canDispatch = can(ctx, "manager");
  const now = new Date();
  const open = workOrder.status !== "completed" && workOrder.status !== "cancelled";
  const { notice } = await props.searchParams;

  return (
    <>
      {notice === "on-site" && (
        <p role="alert" className="mb-4 rounded-md bg-bad-pale px-3 py-2 text-sm text-bad">
          This work order wasn&apos;t cancelled: a technician is on site right now. Wait until they leave, or put
          the visit on hold from the schedule board.
        </p>
      )}
      <PageHeader
        title={`${workOrder.number} — ${workOrder.title}`}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={WORK_ORDER_STATUS_TONE[workOrder.status]}>{WORK_ORDER_STATUS_LABEL[workOrder.status]}</Badge>
            <Badge tone={PRIORITY_TONE[workOrder.priority]}>{PRIORITY_LABEL[workOrder.priority]}</Badge>
            {workOrder.tradeName && <Badge tone="blue">{workOrder.tradeName}</Badge>}
            <span>Opened {formatDate(workOrder.openedOn)}</span>
            {workOrder.createdByName && <span>by {workOrder.createdByName}</span>}
          </span>
        }
        actions={
          canDispatch && (
            <>
              <Link href="/dispatch" className="btn btn-secondary">
                <Icon name="calendar" size={14} /> Schedule board
              </Link>
              {open && (
                <form action={cancelWorkOrder.bind(null, workOrder.id)}>
                  <SubmitButton
                    variant="danger"
                    confirm="Cancel this work order? Visits that have not happened yet are cancelled; completed work is kept."
                  >
                    Cancel work order
                  </SubmitButton>
                </form>
              )}
            </>
          )
        }
      />

      {workOrder.needsReview && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-bad-pale px-3 py-2 text-sm text-bad">
          <span>
            A technician logged work on a visit that dispatch had cancelled. Their time, parts, and notes were kept —
            check what should be billed.
          </span>
          {canDispatch && (
            <form action={clearNeedsReview.bind(null, workOrder.id)}>
              <SubmitButton variant="secondary" className="!px-2 !py-1 !text-xs">
                Mark reviewed
              </SubmitButton>
            </form>
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          <Card title="Visits">
            {workOrder.visits.length === 0 ? (
              <EmptyState title="No visits" />
            ) : (
              <ul className="divide-y divide-line">
                {workOrder.visits.map((v) => (
                  <li key={v.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-medium text-ink">
                        Visit {v.seq}
                        <Badge tone={VISIT_STATUS_TONE[v.status]}>{VISIT_STATUS_LABEL[v.status]}</Badge>
                      </span>
                      <span className="text-xs text-ink-soft">
                        {v.technicianName ?? "Unassigned"} · {formatDuration(v.durationMinutes)}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-ink-soft">
                      {v.scheduledDate && v.startMinute !== null
                        ? `${formatDate(v.scheduledDate)} at ${minutesToLabel(v.startMinute)}`
                        : "Waiting in the dispatch backlog"}
                    </div>
                    {v.arrivedAt && (
                      <div className="mt-1 text-xs text-ink-faint">
                        Arrived {formatTimestamp(v.arrivedAt)}
                        {v.completedAt && ` · completed ${formatTimestamp(v.completedAt)}`}
                      </div>
                    )}
                    {v.workPerformed && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-soft">{v.workPerformed}</p>}
                    {v.internalNotes && <p className="mt-1 text-xs text-ink-faint">{v.internalNotes}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Discussion and history">
            <p className="mb-3 text-sm text-ink-soft">
              What everyone working this job has said, alongside what actually happened to it.
            </p>
            <CommentForm action={addWorkOrderComment.bind(null, workOrder.id)} />
            <div className="mt-4 border-t border-line pt-4">
              <JobTimeline
                entries={timeline}
                emptyText="Nothing recorded yet. Say something to start the thread."
                visibilityAction={canDispatch ? setCommentVisibility : undefined}
              />
            </div>
          </Card>

          {workOrder.reportedProblem && (
            <Card title="What the customer reported">
              <p className="whitespace-pre-wrap text-sm text-ink-soft">{workOrder.reportedProblem}</p>
            </Card>
          )}

          {canDispatch && open && (
            <Card title="Add another visit">
              <p className="mb-3 text-sm text-ink-soft">
                For a return trip — parts on order, a second pair of hands, or a follow-up check. It goes into the
                backlog for scheduling.
              </p>
              <SimpleForm
                action={addVisit.bind(null, workOrder.id)}
                submitLabel="Add visit"
                columns={2}
                fields={[
                  { name: "durationHours", label: "Expected hours", required: true, defaultValue: "2", inputMode: "decimal" },
                  { name: "note", label: "Note for the technician" },
                ]}
              />
            </Card>
          )}
        </div>

        <div className="space-y-4">
          <Card title="Where">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-ink-soft">Customer</dt>
              <dd>
                {workOrder.customerId && workOrder.customerName ? (
                  <Link href={`/customers/${workOrder.customerId}`} className="link">
                    {workOrder.customerName}
                  </Link>
                ) : (
                  "In-house"
                )}
              </dd>
              <dt className="text-ink-soft">Site</dt>
              <dd>{workOrder.siteName ?? "—"}</dd>
              {workOrder.siteAddress && (
                <>
                  <dt className="text-ink-soft">Address</dt>
                  <dd>{workOrder.siteAddress}</dd>
                </>
              )}
              {workOrder.siteContactName && (
                <>
                  <dt className="text-ink-soft">Site contact</dt>
                  <dd>
                    {workOrder.siteContactName}
                    {workOrder.siteContactPhone && ` · ${workOrder.siteContactPhone}`}
                  </dd>
                </>
              )}
            </dl>
            {workOrder.siteAccessNotes && (
              <p className="mt-3 rounded-md bg-paper px-3 py-2 text-xs text-ink-soft">
                <span className="font-semibold text-ink">Access: </span>
                {workOrder.siteAccessNotes}
              </p>
            )}
          </Card>

          {workOrder.assetId && (
            <Card title="Equipment">
              <p className="text-sm">
                <Link href={`/assets/${workOrder.assetId}`} className="link">
                  {workOrder.assetName}
                </Link>
              </p>
              <p className="mt-1 text-xs text-ink-soft">
                {[workOrder.assetCategory, workOrder.assetManufacturer, workOrder.assetModel].filter(Boolean).join(" · ")}
              </p>
              {workOrder.assetSerial && <p className="text-xs text-ink-faint">Serial {workOrder.assetSerial}</p>}
            </Card>
          )}

          <Card title="Commercials">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-ink-soft">PO number</dt>
              <dd>{workOrder.poNumber || "—"}</dd>
              <dt className="text-ink-soft">Not to exceed</dt>
              <dd>{workOrder.nteCents ? formatMoney(workOrder.nteCents) : "—"}</dd>
              <dt className="text-ink-soft">Promised by</dt>
              <dd className={isOverdue(workOrder, now) ? "font-semibold text-bad" : undefined}>
                {workOrder.promisedBy ? formatTimestamp(workOrder.promisedBy) : "—"}
                {isOverdue(workOrder, now) && " · late"}
              </dd>
              <dt className="text-ink-soft">Reported by</dt>
              <dd>
                {workOrder.requestedByName || "—"}
                {workOrder.requestedByPhone && ` · ${workOrder.requestedByPhone}`}
              </dd>
            </dl>
          </Card>
        </div>
      </div>

      <p className="mt-4">
        <Link href="/work-orders" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> All work orders
        </Link>
      </p>
    </>
  );
}
