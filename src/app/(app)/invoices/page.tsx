import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Badge, ButtonLink, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { requireOfficeUser } from "@/lib/dal";
import { formatDate, todayIso } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { daysOverdue, INVOICE_STATUS_LABEL, isInvoiceOutstanding } from "@/lib/domain/invoices";
import { INVOICE_STATUS_TONE } from "@/lib/labels";
import { listBillableJobs, listInvoices } from "@/lib/fsm/invoices";

export const metadata: Metadata = { title: "Invoices · Brazely" };

export default async function InvoicesPage(props: PageProps<"/invoices">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" ? sp.status : "";
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";

  const db = await getDb();
  const [invoices, billable] = await Promise.all([listInvoices(db, ctx.orgId), listBillableJobs(db, ctx.orgId)]);
  const today = todayIso();

  const rows = invoices.filter(
    (invoice) =>
      (!status || invoice.status === status) &&
      (!q || [invoice.number, invoice.customerName].join(" ").toLowerCase().includes(q)),
  );

  const outstanding = invoices.filter((invoice) => isInvoiceOutstanding(invoice.status));
  const owed = outstanding.reduce((total, invoice) => total + invoice.totalCents, 0);
  const late = outstanding.filter((invoice) => daysOverdue(invoice, today) > 0);
  const lateOwed = late.reduce((total, invoice) => total + invoice.totalCents, 0);

  return (
    <>
      <PageHeader
        title="Invoices"
        subtitle="What you have billed, and what is still owed."
        actions={
          <ButtonLink href="/invoices/new" variant="primary">
            Raise an invoice
          </ButtonLink>
        }
      />

      {billable.length > 0 && (
        <div className="mb-4 rounded-md bg-ok-pale px-3 py-2 text-sm text-ok">
          {billable.length === 1 ? "1 finished job is" : `${billable.length} finished jobs are`} ready to charge and not
          on an invoice yet.{" "}
          <Link href="/invoices/new" className="link">
            Bill them
          </Link>
          .
        </div>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Kpi label="Outstanding" value={formatMoney(owed)} sub={`${outstanding.length} unpaid`} />
        <Kpi
          label="Overdue"
          value={formatMoney(lateOwed)}
          sub={`${late.length} past due`}
          tone={late.length ? "red" : "gray"}
        />
        <Kpi label="Waiting to bill" value={billable.length} tone={billable.length ? "green" : "gray"} />
      </div>

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search number or customer"
          className="input sm:max-w-sm"
          aria-label="Search invoices"
        />
        <select name="status" defaultValue={status} className="input sm:max-w-xs" aria-label="Status">
          <option value="">Any status</option>
          {Object.entries(INVOICE_STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {invoices.length === 0 ? (
        <EmptyState title="Nothing billed yet">
          A job becomes billable once its sales order is marked ready to charge. Raise an invoice to put one or more of
          them in front of a customer.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No invoices match those filters" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Status</th>
                <th className="num">Jobs</th>
                <th className="num">Total</th>
                <th>Due</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((invoice) => {
                const over = daysOverdue(invoice, today);
                return (
                  <tr key={invoice.id}>
                    <td>
                      <Link href={`/invoices/${invoice.id}`} className="link">
                        {invoice.number}
                      </Link>
                      {invoice.issuedOn && (
                        <div className="text-xs text-ink-soft">Issued {formatDate(invoice.issuedOn)}</div>
                      )}
                    </td>
                    <td className="text-ink-soft">{invoice.customerName}</td>
                    <td>
                      <Badge tone={INVOICE_STATUS_TONE[invoice.status]}>{INVOICE_STATUS_LABEL[invoice.status]}</Badge>
                    </td>
                    <td className="num text-ink-soft">{invoice.jobCount}</td>
                    <td className="num">{formatMoney(invoice.totalCents)}</td>
                    <td className="whitespace-nowrap text-ink-soft">
                      {invoice.dueOn ? (
                        <span className={over > 0 ? "font-semibold text-bad" : undefined}>
                          {formatDate(invoice.dueOn)}
                          {over > 0 && ` · ${over}d late`}
                        </span>
                      ) : (
                        <span className="text-ink-faint">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-xs text-ink-soft">
        Showing {rows.length} of {invoices.length}.
      </p>
    </>
  );
}
