import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { Badge, EmptyState, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatDate } from "@/lib/domain/dates";
import {
  isOverdue,
  PRIORITY_LABEL,
  PRIORITY_TONE,
  WORK_ORDER_STATUS_LABEL,
  WORK_ORDER_STATUS_TONE,
} from "@/lib/domain/work-orders";
import { listWorkOrders } from "@/lib/fsm/queries";

export const metadata: Metadata = { title: "Work Orders · Brazely" };

const OPEN_STATUSES = ["new", "scheduled", "in_progress", "awaiting_parts"];

export default async function WorkOrdersPage(props: PageProps<"/work-orders">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const status = typeof sp.status === "string" ? sp.status : "";
  const show = typeof sp.show === "string" ? sp.show : "open";

  const db = await getDb();
  const all = await listWorkOrders(db, ctx.orgId);
  const now = new Date();

  const scoped = show === "all" ? all : all.filter((w) => OPEN_STATUSES.includes(w.status));
  const rows = scoped.filter(
    (w) =>
      (!q ||
        [w.number, w.title, w.customerName ?? "", w.siteName ?? "", w.assetName ?? "", w.poNumber]
          .join(" ")
          .toLowerCase()
          .includes(q)) &&
      (!status || w.status === status),
  );
  const review = all.filter((w) => w.needsReview);

  return (
    <>
      <PageHeader
        title="Work Orders"
        subtitle="Every customer problem, and the visits booked to deal with it."
        actions={
          can(ctx, "manager") && (
            <>
              <Link href="/dispatch" className="btn btn-secondary">
                <Icon name="calendar" size={14} /> Schedule board
              </Link>
              <Link href="/work-orders/new" className="btn btn-primary">
                <Icon name="plus" size={14} /> New work order
              </Link>
            </>
          )
        }
      />

      {review.length > 0 && (
        <div className="mb-4 rounded-md bg-bad-pale px-3 py-2 text-sm text-bad">
          {review.length === 1 ? "1 work order needs" : `${review.length} work orders need`} review — work was logged
          after dispatch cancelled the visit.{" "}
          {review.map((w, i) => (
            <span key={w.id}>
              {i > 0 && ", "}
              <Link href={`/work-orders/${w.id}`} className="font-semibold underline">
                {w.number}
              </Link>
            </span>
          ))}
        </div>
      )}

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search number, title, customer, site, PO"
          className="input sm:max-w-sm"
          aria-label="Search work orders"
        />
        <select name="status" defaultValue={status} className="input sm:max-w-xs" aria-label="Status">
          <option value="">Any status</option>
          {Object.entries(WORK_ORDER_STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select name="show" defaultValue={show} className="input sm:max-w-xs" aria-label="Which work orders">
          <option value="open">Open only</option>
          <option value="all">Everything</option>
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {all.length === 0 ? (
        <EmptyState title="No work orders yet">
          A work order is one customer problem. Each one starts with a visit in the dispatch backlog.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No work orders match those filters" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Work order</th>
                <th>Customer and site</th>
                <th>Priority</th>
                <th>Status</th>
                <th className="num">Visits</th>
                <th>Next visit</th>
                <th>Promised</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id}>
                  <td>
                    <Link href={`/work-orders/${w.id}`} className="link">
                      {w.number}
                    </Link>
                    <div className="text-xs text-ink-soft">{w.title}</div>
                    {w.assetName && <div className="text-xs text-ink-faint">{w.assetName}</div>}
                  </td>
                  <td className="text-ink-soft">
                    {w.customerName ?? "In-house"}
                    {w.siteName && <div className="text-xs text-ink-faint">{w.siteName}</div>}
                  </td>
                  <td>
                    <Badge tone={PRIORITY_TONE[w.priority]}>{PRIORITY_LABEL[w.priority]}</Badge>
                  </td>
                  <td>
                    <Badge tone={WORK_ORDER_STATUS_TONE[w.status]}>{WORK_ORDER_STATUS_LABEL[w.status]}</Badge>
                    {w.needsReview && (
                      <div className="mt-1">
                        <Badge tone="red">Needs review</Badge>
                      </div>
                    )}
                  </td>
                  <td className="num">{w.visitCount}</td>
                  <td className="whitespace-nowrap text-ink-soft">
                    {w.nextVisitDate ? formatDate(w.nextVisitDate) : <span className="text-ink-faint">Not scheduled</span>}
                  </td>
                  <td className="whitespace-nowrap">
                    {w.promisedBy ? (
                      <span className={isOverdue(w, now) ? "font-semibold text-bad" : "text-ink-soft"}>
                        {formatDate(w.promisedBy.toISOString().slice(0, 10))}
                        {isOverdue(w, now) && " · late"}
                      </span>
                    ) : (
                      <span className="text-ink-faint">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-xs text-ink-soft">
        Showing {rows.length} of {all.length} work orders.
      </p>
    </>
  );
}
