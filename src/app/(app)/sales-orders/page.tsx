import type { Metadata } from "next";
import { SALES_ORDER_STATUS_TONE } from "@/lib/labels";
import Link from "next/link";
import { getDb } from "@/db";
import { Badge, EmptyState, PageHeader } from "@/components/ui";
import { requireOfficeUser } from "@/lib/dal";
import { formatDate } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { exceedsNotToExceed, SALES_ORDER_STATUS_LABEL } from "@/lib/domain/pricing";
import { listSalesOrders } from "@/lib/fsm/queries";

export const metadata: Metadata = { title: "Sales Orders · Brazely" };

export default async function SalesOrdersPage(props: PageProps<"/sales-orders">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" ? sp.status : "";
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";

  const orders = await listSalesOrders(await getDb(), ctx.orgId);
  const rows = orders.filter(
    (o) =>
      (!status || o.status === status) &&
      (!q || [o.number, o.workOrderNumber, o.workOrderTitle, o.customerName ?? ""].join(" ").toLowerCase().includes(q)),
  );
  const needingPrices = orders.filter((o) => o.status === "draft" && o.unpricedCount > 0).length;

  return (
    <>
      <PageHeader
        title="Sales Orders"
        subtitle="What technicians used and how long they took, priced and ready to charge."
      />

      {needingPrices > 0 && (
        <div className="mb-4 rounded-md bg-warn-pale px-3 py-2 text-sm text-warn">
          {needingPrices === 1 ? "1 sales order has" : `${needingPrices} sales orders have`} a line with no price —
          usually a part that wasn&apos;t in the price book.
        </div>
      )}

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search number, work order, customer"
          className="input sm:max-w-sm"
          aria-label="Search sales orders"
        />
        <select name="status" defaultValue={status} className="input sm:max-w-xs" aria-label="Status">
          <option value="">Any status</option>
          {Object.entries(SALES_ORDER_STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {orders.length === 0 ? (
        <EmptyState title="Nothing to charge yet">
          A sales order appears here as soon as a technician logs parts or time against a job.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No sales orders match those filters" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Sales order</th>
                <th>Customer</th>
                <th>Status</th>
                <th className="num">Lines</th>
                <th className="num">Total</th>
                <th>Raised</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => {
                const over = exceedsNotToExceed(o.totalCents, o.nteCents);
                return (
                  <tr key={o.id}>
                    <td>
                      <Link href={`/sales-orders/${o.id}`} className="link">
                        {o.number}
                      </Link>
                      <div className="text-xs text-ink-soft">
                        {o.workOrderNumber} · {o.workOrderTitle}
                      </div>
                    </td>
                    <td className="text-ink-soft">
                      {o.customerName ?? "In-house"}
                      {o.siteName && <div className="text-xs text-ink-faint">{o.siteName}</div>}
                    </td>
                    <td>
                      <Badge tone={SALES_ORDER_STATUS_TONE[o.status]}>{SALES_ORDER_STATUS_LABEL[o.status]}</Badge>
                      {o.unpricedCount > 0 && (
                        <div className="mt-1">
                          <Badge tone="amber">{o.unpricedCount} unpriced</Badge>
                        </div>
                      )}
                    </td>
                    <td className="num">{o.lineCount}</td>
                    <td className="num">
                      <span className={over ? "font-semibold text-bad" : undefined}>{formatMoney(o.totalCents)}</span>
                      {over && <div className="text-xs text-bad">over the {formatMoney(o.nteCents)} limit</div>}
                    </td>
                    <td className="whitespace-nowrap text-ink-soft">
                      {formatDate(o.createdAt.toISOString().slice(0, 10))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-xs text-ink-soft">
        Showing {rows.length} of {orders.length}.
      </p>
    </>
  );
}
