import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { SendPanel } from "@/components/send-panel";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatDate, todayIso } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import {
  composeInvoiceEmail,
  daysOverdue,
  INVOICE_STATUS_LABEL,
  INVOICE_TERMS_LABEL,
  invoiceTotalCents,
} from "@/lib/domain/invoices";
import { getInvoice } from "@/lib/fsm/invoices";
import { INVOICE_STATUS_TONE, LINE_KIND_LABEL } from "@/lib/labels";
import { isUuid } from "@/lib/validation";
import { markInvoicePaid, markInvoiceSent, setInvoiceStatus } from "../actions";

export const metadata: Metadata = { title: "Invoice · Brazely" };

export default async function InvoicePage(props: PageProps<"/invoices/[id]">) {
  const ctx = await requireOfficeUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();

  const invoice = await getInvoice(await getDb(), ctx.orgId, id);
  if (!invoice) notFound();

  const manager = can(ctx, "manager");
  const jobs = invoice.jobs.map((job) => ({
    heading: `${job.workOrderNumber} — ${job.workOrderTitle}`,
    lines: job.lines,
  }));
  const total = invoiceTotalCents(jobs);
  const over = daysOverdue(invoice, todayIso());

  const email = composeInvoiceEmail({
    orgName: ctx.orgName,
    number: invoice.number,
    customerName: invoice.customerName,
    issuedOn: invoice.issuedOn ? formatDate(invoice.issuedOn) : "",
    dueOn: invoice.dueOn ? formatDate(invoice.dueOn) : "",
    terms: invoice.terms,
    notes: invoice.notes,
    jobs,
  });

  return (
    <>
      <PageHeader
        title={`${invoice.number} · ${invoice.customerName}`}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={INVOICE_STATUS_TONE[invoice.status]}>{INVOICE_STATUS_LABEL[invoice.status]}</Badge>
            {over > 0 && <Badge tone="red">{over} days late</Badge>}
            <span className="text-ink-soft">{INVOICE_TERMS_LABEL[invoice.terms]}</span>
          </span>
        }
        actions={
          manager && invoice.status !== "paid" && invoice.status !== "void" ? (
            <div className="flex flex-wrap gap-2">
              {invoice.status === "sent" && (
                <form action={setInvoiceStatus.bind(null, invoice.id, "draft")}>
                  <SubmitButton variant="secondary">Back to draft</SubmitButton>
                </form>
              )}
              <form action={setInvoiceStatus.bind(null, invoice.id, "void")}>
                <SubmitButton
                  variant="danger"
                  confirm={`Void ${invoice.number}? The jobs on it go back to waiting to be billed.`}
                >
                  Void
                </SubmitButton>
              </form>
            </div>
          ) : undefined
        }
      />

      {invoice.status === "void" && (
        <div className="mb-4 rounded-md bg-warn-pale px-3 py-2 text-sm text-warn">
          Voided. The jobs it covered went back to waiting to be billed. The number is kept on purpose — a gap in the
          sequence is harder to explain than a withdrawn invoice.
        </div>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Kpi label="Total" value={formatMoney(total)} tone={invoice.status === "paid" ? "green" : "gray"} />
        <Kpi label="Jobs" value={invoice.jobs.length} />
        <Kpi label="Issued" value={invoice.issuedOn ? formatDate(invoice.issuedOn) : "—"} />
        <Kpi
          label="Due"
          value={invoice.dueOn ? formatDate(invoice.dueOn) : "—"}
          tone={over > 0 ? "red" : "gray"}
        />
      </div>

      {invoice.jobs.length === 0 ? (
        <EmptyState title="No jobs on this invoice" />
      ) : (
        invoice.jobs.map((job) => (
          <Card
            key={job.salesOrderId}
            title={`${job.workOrderNumber} — ${job.workOrderTitle}`}
            className="mb-4"
            actions={
              <Link href={`/sales-orders/${job.salesOrderId}`} className="link text-xs">
                {job.salesOrderNumber}
              </Link>
            }
          >
            {job.lines.length === 0 ? (
              <p className="text-sm text-ink-faint">Nothing was charged on this job.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>What</th>
                      <th className="num">Qty</th>
                      <th className="num">Each</th>
                      <th className="num">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.lines.map((line) => (
                      <tr key={line.id}>
                        <td>
                          <div className="text-ink">{line.description}</div>
                          <div className="text-xs text-ink-faint">{LINE_KIND_LABEL[line.kind]}</div>
                        </td>
                        <td className="num">{line.quantity}</td>
                        <td className="num">{formatMoney(line.unitPriceCents, { exact: true })}</td>
                        <td className="num">
                          {formatMoney(Math.round(line.quantity * line.unitPriceCents), { exact: true })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        ))
      )}

      {invoice.notes && (
        <Card title="Note" className="mb-4">
          <p className="whitespace-pre-wrap text-sm text-ink">{invoice.notes}</p>
        </Card>
      )}

      {manager && (invoice.status === "draft" || invoice.status === "sent") && (
        <Card title="Send it" className="mb-4">
          <p className="mb-3 text-sm text-ink-soft">
            Copy this into an email from your own account, so a query about the bill reaches you rather than a no-reply
            address.
          </p>
          <SendPanel subject={email.subject} body={email.body} to={invoice.customerEmail ?? ""} disabled={false} />
          <div className="mt-4 border-t border-line pt-4">
            {invoice.status === "sent" ? (
              <p className="text-sm text-ink-soft">
                Sent{invoice.sentAt && ` on ${formatDate(invoice.sentAt.toISOString().slice(0, 10))}`}
                {invoice.sentToEmail && ` to ${invoice.sentToEmail}`}.
              </p>
            ) : (
              <SimpleForm
                action={markInvoiceSent.bind(null, invoice.id)}
                submitLabel="Mark as sent"
                inline
                fields={[
                  {
                    name: "sentToEmail",
                    label: "Sent to",
                    type: "email",
                    defaultValue: invoice.customerEmail ?? "",
                    placeholder: "accounts@customer.com",
                  },
                ]}
              />
            )}
          </div>
        </Card>
      )}

      {manager && invoice.status === "sent" && (
        <Card title="Record payment" className="mb-4">
          <SimpleForm
            action={markInvoicePaid.bind(null, invoice.id)}
            submitLabel="Mark paid"
            inline
            fields={[{ name: "paymentReference", label: "Reference", placeholder: "Cheque 1182" }]}
          />
        </Card>
      )}

      {invoice.status === "paid" && (
        <Card title="Paid" className="mb-4">
          <p className="text-sm text-ink">
            Paid{invoice.paidAt && ` on ${formatDate(invoice.paidAt.toISOString().slice(0, 10))}`}
            {invoice.paymentReference && ` · ${invoice.paymentReference}`}.
          </p>
        </Card>
      )}

      <p>
        <Link href="/invoices" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> All invoices
        </Link>
      </p>
    </>
  );
}
