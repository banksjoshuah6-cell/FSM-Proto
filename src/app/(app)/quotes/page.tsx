import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { Badge, EmptyState, Kpi, PageHeader, cx } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { formatDate } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { sumCents } from "@/lib/portfolio";
import { listSavings, loadRecords } from "@/lib/queries";
import { RecordStatusBadge } from "../records/record-badges";

export const metadata: Metadata = { title: "Quote audit · Brazely" };

const FILTERS = [
  { key: "open", label: "Open" },
  { key: "flagged", label: "Above fair price" },
  { key: "warranty", label: "Possible warranty" },
  { key: "all", label: "All quotes" },
] as const;

export default async function QuotesPage(props: PageProps<"/quotes">) {
  const ctx = await requireUser();
  const sp = await props.searchParams;
  const filter = FILTERS.find((f) => f.key === sp.show)?.key ?? "open";

  const db = await getDb();
  const [all, savings] = await Promise.all([loadRecords(db, ctx.orgId, { kind: "quote" }), listSavings(db, ctx.orgId)]);
  const open = all.filter((q) => q.record.status === "pending");
  const flagged = open.filter((q) => q.audit.overCents > 0);
  const warranty = open.filter((q) => q.coveredBy.length > 0 && q.record.warrantyClaim === "none");
  const negotiated = sumCents(
    savings.filter((s) => s.entry.type === "quote_negotiated"),
    (s) => s.entry.amountCents,
  );
  const unbenchmarked = open.filter((q) => !q.audit.fullyBenchmarked).length;

  const shown = { open, flagged, warranty, all }[filter];
  const counts = { open: open.length, flagged: flagged.length, warranty: warranty.length, all: all.length };

  return (
    <>
      <PageHeader
        title="Quote audit"
        subtitle="Every line of every quote, checked against fair pricing before you approve it."
        actions={
          can(ctx, "manager") && (
            <Link href="/records/new?kind=quote" className="btn btn-primary">
              <Icon name="plus" size={14} /> Add quote
            </Link>
          )
        }
      />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Open quotes" value={open.length} sub={`${formatMoney(sumCents(open, (q) => q.record.totalCents))} awaiting a decision`} />
        <Kpi
          label="Above fair price"
          value={flagged.length}
          sub={flagged.length ? `avg ${Math.round(sumCents(flagged, (q) => q.audit.overPct) / flagged.length)}% over` : "nothing flagged"}
          tone={flagged.length ? "red" : "green"}
        />
        <Kpi label="Overcharge at risk" value={formatMoney(sumCents(flagged, (q) => q.audit.overCents))} sub="above the fair-price ceiling" tone={flagged.length ? "red" : "gray"} />
        <Kpi label="Negotiated savings" value={formatMoney(negotiated)} sub="logged in the savings ledger" tone="green" />
      </div>

      {unbenchmarked > 0 && (
        <p className="mb-4 text-sm text-ink-soft">
          {unbenchmarked} open quote{unbenchmarked === 1 ? " has" : "s have"} lines without a fair-price range.{" "}
          <Link href="/price-book" className="link">
            Add them to the price book
          </Link>{" "}
          so they&apos;re checked automatically.
        </p>
      )}

      <nav className="mb-4 flex flex-wrap gap-2" aria-label="Filter quotes">
        {FILTERS.map((f) => (
          <Link
            key={f.key}
            href={`/quotes?show=${f.key}`}
            className={cx("rounded-full border px-3.5 py-1.5 text-sm", filter === f.key ? "border-chrome bg-chrome text-chrome-text" : "border-line bg-surface text-ink-soft")}
          >
            {f.label} ({counts[f.key]})
          </Link>
        ))}
      </nav>

      {shown.length === 0 ? (
        <EmptyState title={all.length ? "No quotes match this filter" : "No quotes yet"}>
          {all.length ? null : "Add a quote from an asset's page, or import them from a spreadsheet."}
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Vendor</th>
                <th>Date</th>
                <th className="num">Quoted</th>
                <th className="num">Fair range</th>
                <th className="num">Over</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown
                .slice()
                .sort((a, b) => b.audit.overCents - a.audit.overCents)
                .map(({ record, asset, audit, coveredBy }) => (
                  <tr key={record.id}>
                    <td>
                      <Link href={`/records/${record.id}`} className="link">
                        {asset.name}
                      </Link>
                      <div className="text-xs text-ink-soft">{record.description || asset.locationName || ""}</div>
                    </td>
                    <td className="text-ink-soft">{record.vendorName}</td>
                    <td className="whitespace-nowrap text-ink-soft">{formatDate(record.issuedOn)}</td>
                    <td className="num">{formatMoney(record.totalCents)}</td>
                    <td className="num text-ink-soft">{audit.hasBenchmark ? `${formatMoney(audit.benchLowCents)}–${formatMoney(audit.benchHighCents)}` : "—"}</td>
                    <td className="num">
                      {audit.overCents > 0 ? (
                        <span className="font-semibold text-bad">
                          +{formatMoney(audit.overCents)} ({audit.overPct}%)
                        </span>
                      ) : audit.hasBenchmark ? (
                        <span className="text-ok">In range</span>
                      ) : (
                        <span className="text-ink-faint">No range</span>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        <RecordStatusBadge kind="quote" status={record.status} />
                        {coveredBy.length > 0 && record.warrantyClaim === "none" && <Badge tone="amber">Warranty?</Badge>}
                        {record.challengedAt && <Badge tone="blue">Challenged</Badge>}
                      </div>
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
