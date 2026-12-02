import type { Metadata } from "next";
import { SALES_ORDER_STATUS_TONE } from "@/lib/labels";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatMoney } from "@/lib/domain/money";
import { exceedsNotToExceed, SALES_ORDER_STATUS_LABEL, salesOrderTotals } from "@/lib/domain/pricing";
import { getSalesOrder } from "@/lib/fsm/queries";
import { LINE_KINDS, LINE_KIND_LABEL } from "@/lib/labels";
import { isUuid } from "@/lib/validation";
import {
  addSalesOrderLine,
  rebuildSalesOrder,
  removeSalesOrderLine,
  setSalesOrderStatus,
  updateSalesOrderLine,
} from "../actions";
import { LineEditor } from "./line-editor";

export const metadata: Metadata = { title: "Sales order · Brazely" };

export default async function SalesOrderPage(props: PageProps<"/sales-orders/[id]">) {
  const ctx = await requireOfficeUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();

  const order = await getSalesOrder(await getDb(), ctx.orgId, id);
  if (!order) notFound();

  const canEdit = can(ctx, "manager") && order.status === "draft";
  const totals = salesOrderTotals(order.lines);
  const over = exceedsNotToExceed(totals.totalCents, order.nteCents);
  const unpriced = order.lines.filter((l) => l.unitPriceCents === 0);

  return (
    <>
      <PageHeader
        title={order.number}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={SALES_ORDER_STATUS_TONE[order.status]}>{SALES_ORDER_STATUS_LABEL[order.status]}</Badge>
            <Link href={`/work-orders/${order.workOrderId}`} className="link">
              {order.workOrderNumber}
            </Link>
            <span>{order.workOrderTitle}</span>
          </span>
        }
        actions={
          can(ctx, "manager") && (
            <>
              {order.status === "draft" && (
                <>
                  <form action={rebuildSalesOrder.bind(null, order.id)}>
                    <SubmitButton variant="secondary">Rebuild from the visits</SubmitButton>
                  </form>
                  <form action={setSalesOrderStatus.bind(null, order.id, "ready")}>
                    <SubmitButton
                      variant="success"
                      confirm={
                        unpriced.length
                          ? `${unpriced.length} line(s) still have no price. Mark ready to charge anyway?`
                          : undefined
                      }
                    >
                      Ready to charge
                    </SubmitButton>
                  </form>
                </>
              )}
              {order.status === "ready" && (
                <form action={setSalesOrderStatus.bind(null, order.id, "draft")}>
                  <SubmitButton variant="secondary">Reopen</SubmitButton>
                </form>
              )}
            </>
          )
        }
      />

      {order.invoiceId && (
        <div className="mb-4 rounded-md bg-ok-pale px-3 py-2 text-sm text-ok">
          Billed on{" "}
          <Link href={`/invoices/${order.invoiceId}`} className="link">
            its invoice
          </Link>
          . That is why nothing on this job can be changed any more.
        </div>
      )}

      {order.status === "ready" && !order.invoiceId && can(ctx, "manager") && (
        <div className="mb-4 rounded-md bg-brand-pale px-3 py-2 text-sm text-brand-deep">
          Ready to charge.{" "}
          <Link href={`/invoices/new?customer=${order.customerId ?? ""}`} className="link">
            Put it on an invoice
          </Link>
          , on its own or with this customer&apos;s other finished jobs.
        </div>
      )}

      {over && (
        <div className="mb-4 rounded-md bg-bad-pale px-3 py-2 text-sm text-bad">
          This is {formatMoney(totals.totalCents - (order.nteCents ?? 0))} over the{" "}
          {formatMoney(order.nteCents)} the customer authorised. Get it agreed before charging.
        </div>
      )}
      {unpriced.length > 0 && order.status === "draft" && (
        <div className="mb-4 rounded-md bg-warn-pale px-3 py-2 text-sm text-warn">
          {unpriced.length === 1 ? "One line has" : `${unpriced.length} lines have`} no price — a part the technician
          couldn&apos;t find in the price book. Edit the line to price it.
        </div>
      )}

      <div className="mb-4 grid gap-4 sm:grid-cols-4">
        <Kpi label="Parts" value={formatMoney(totals.partsCents)} />
        <Kpi label="Labour" value={formatMoney(totals.laborCents)} />
        <Kpi label="Travel" value={formatMoney(totals.travelCents)} />
        <Kpi label="Total" value={formatMoney(totals.totalCents)} tone={over ? "red" : "green"} />
      </div>

      <Card title="Lines" className="mb-4">
        {order.lines.length === 0 ? (
          <EmptyState title="Nothing on this sales order yet">
            Lines appear as technicians log parts and time against the job.
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>What</th>
                  <th className="num">Qty</th>
                  <th className="num">Each</th>
                  <th className="num">Total</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {order.lines.map((line) =>
                  canEdit ? (
                    <LineEditor
                      key={line.id}
                      line={line}
                      action={updateSalesOrderLine.bind(null, line.id)}
                      remove={removeSalesOrderLine.bind(null, line.id)}
                    />
                  ) : (
                    <tr key={line.id}>
                      <td>
                        <div className="text-ink">{line.description}</div>
                        <div className="text-xs text-ink-faint">{line.kind}</div>
                      </td>
                      <td className="num">{line.quantity}</td>
                      <td className="num">{formatMoney(line.unitPriceCents, { exact: true })}</td>
                      <td className="num">{formatMoney(Math.round(line.quantity * line.unitPriceCents), { exact: true })}</td>
                      <td />
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canEdit && (
        <Card title="Add a line by hand" className="mb-4 max-w-2xl">
          <SimpleForm
            action={addSalesOrderLine.bind(null, order.id)}
            submitLabel="Add line"
            columns={2}
            fields={[
              { name: "description", label: "What", required: true, wide: true },
              {
                name: "kind",
                label: "Type",
                type: "select",
                defaultValue: "part",
                options: LINE_KINDS.map((k) => ({ value: k, label: LINE_KIND_LABEL[k] })),
              },
              { name: "quantity", label: "Quantity", defaultValue: "1", inputMode: "decimal" },
              { name: "unitPrice", label: "Price each ($)", inputMode: "decimal" },
            ]}
          />
        </Card>
      )}

      <p className="mt-4">
        <Link href="/sales-orders" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> All sales orders
        </Link>
      </p>
    </>
  );
}
