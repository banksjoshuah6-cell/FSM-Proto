import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { Badge, EmptyState, Kpi, PageHeader, cx } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { formatDate, todayIso, yearOf } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { sumCents } from "@/lib/portfolio";
import { loadRecords } from "@/lib/queries";
import { markInvoicePaid } from "../records/actions";
import { RecordStatusBadge } from "../records/record-badges";

export const metadata: Metadata = { title: "Invoices · Brazely" };

const FILTERS = [
  { key: "unpaid", label: "Unpaid" },
  { key: "paid", label: "Paid" },
  { key: "all", label: "All" },
] as const;

export default async function InvoicesPage(props: PageProps<"/invoices">) {
  const ctx = await requireUser();
  const sp = await props.searchParams;
  const filter = FILTERS.find((f) => f.key === sp.show)?.key ?? "unpaid";
  const all = await loadRecords(await getDb(), ctx.orgId, { kind: "invoice" });
  const unpaid = all.filter((i) => i.record.status === "unpaid");
  const year = yearOf(todayIso());
  const paidThisYear = all.filter((i) => i.record.status === "paid" && yearOf(i.record.issuedOn) === year);
  const shown = filter === "all" ? all : all.filter((i) => i.record.status === filter);
  const canPay = can(ctx, "manager");

  return (
    <>
      <PageHeader
        title="Invoices"
        subtitle="Completed work across every location."
        actions={
          canPay && (
            <Link href="/records/new?kind=invoice" className="btn btn-primary">
              <Icon name="plus" size={14} /> Add invoice
            </Link>
          )
        }
      />
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Kpi label="Open balance" value={formatMoney(sumCents(unpaid, (i) => i.record.totalCents))} sub={`${unpaid.length} unpaid`} tone={unpaid.length ? "red" : "green"} />
        <Kpi label={`Paid in ${year}`} value={formatMoney(sumCents(paidThisYear, (i) => i.record.totalCents))} sub={`${paidThisYear.length} invoices`} />
        <Kpi
          label="Possibly under warranty"
          value={all.filter((i) => i.coveredBy.length > 0 && i.record.warrantyClaim === "none").length}
          sub="invoices worth checking for a claim"
          tone="amber"
        />
      </div>

      <nav className="mb-4 flex flex-wrap gap-2" aria-label="Filter invoices">
        {FILTERS.map((f) => (
          <Link
            key={f.key}
            href={`/invoices?show=${f.key}`}
            className={cx("rounded-full border px-3.5 py-1.5 text-sm", filter === f.key ? "border-chrome bg-chrome text-chrome-text" : "border-line bg-surface text-ink-soft")}
          >
            {f.label}
          </Link>
        ))}
      </nav>

      {shown.length === 0 ? (
        <EmptyState title="No invoices here" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Vendor</th>
                <th>Date</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map(({ record, asset, coveredBy }) => (
                <tr key={record.id}>
                  <td>
                    <Link href={`/records/${record.id}`} className="link">
                      {asset.name}
                    </Link>
                    <div className="text-xs text-ink-soft">{record.description || asset.locationName || ""}</div>
                  </td>
                  <td className="text-ink-soft">
                    {record.vendorName}
                    {record.docNumber && <div className="text-xs">#{record.docNumber}</div>}
                  </td>
                  <td className="whitespace-nowrap text-ink-soft">{formatDate(record.issuedOn)}</td>
                  <td className="num">{formatMoney(record.totalCents, { exact: true })}</td>
                  <td>
                    <div className="flex flex-wrap gap-1">
                      <RecordStatusBadge kind="invoice" status={record.status} />
                      {coveredBy.length > 0 && record.warrantyClaim === "none" && <Badge tone="amber">Warranty?</Badge>}
                    </div>
                  </td>
                  <td className="text-right">
                    {canPay && record.status === "unpaid" && (
                      <form action={markInvoicePaid.bind(null, record.id)}>
                        <SubmitButton variant="secondary" className="!px-2.5 !py-1 text-xs" confirm={`Mark ${formatMoney(record.totalCents)} as paid?`}>
                          Mark paid
                        </SubmitButton>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
