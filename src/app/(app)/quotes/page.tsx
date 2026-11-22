import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Badge, ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { requireOfficeUser } from "@/lib/dal";
import { formatDate, todayIso } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { QUOTE_STATUS_LABEL } from "@/lib/domain/quotes";
import { QUOTE_STATUS_TONE } from "@/lib/labels";
import { listQuotes } from "@/lib/fsm/quotes";

export const metadata: Metadata = { title: "Quotes · Brazely" };

export default async function QuotesPage(props: PageProps<"/quotes">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" ? sp.status : "";
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";

  const quotes = await listQuotes(await getDb(), ctx.orgId);
  const rows = quotes.filter(
    (quote) =>
      (!status || quote.status === status) &&
      (!q || [quote.number, quote.title, quote.customerName ?? ""].join(" ").toLowerCase().includes(q)),
  );

  const today = todayIso();
  // Sent, past its date, and still unanswered: the customer has gone quiet and
  // somebody should chase it. Worth its own count because an expired quote
  // looks identical to a fresh one in a list sorted by when it was raised.
  const stale = quotes.filter((quote) => quote.status === "sent" && quote.validUntil && quote.validUntil < today).length;
  const awaiting = quotes.filter((quote) => quote.status === "sent").length;
  const toRaise = quotes.filter((quote) => quote.status === "approved" && !quote.raisedWorkOrderId).length;

  return (
    <>
      <PageHeader
        title="Quotes"
        subtitle="What you have offered to do, and what the customer said."
        actions={<ButtonLink href="/quotes/new" variant="primary">New quote</ButtonLink>}
      />

      {toRaise > 0 && (
        <div className="mb-4 rounded-md bg-ok-pale px-3 py-2 text-sm text-ok">
          {toRaise === 1 ? "1 approved quote has" : `${toRaise} approved quotes have`} no work raised yet.
        </div>
      )}
      {stale > 0 && (
        <div className="mb-4 rounded-md bg-warn-pale px-3 py-2 text-sm text-warn">
          {stale === 1 ? "1 quote is" : `${stale} quotes are`} past the date you gave and still unanswered.
        </div>
      )}

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search number, work, customer"
          className="input sm:max-w-sm"
          aria-label="Search quotes"
        />
        <select name="status" defaultValue={status} className="input sm:max-w-xs" aria-label="Status">
          <option value="">Any status</option>
          {Object.entries(QUOTE_STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {quotes.length === 0 ? (
        <EmptyState title="No quotes yet">
          Start one from a technician&apos;s write-up on the{" "}
          <Link href="/deficiencies" className="link">
            deficiencies
          </Link>{" "}
          queue, or raise a blank one for a customer.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No quotes match those filters" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Quote</th>
                <th>Customer</th>
                <th>Status</th>
                <th className="num">Total</th>
                <th>Valid until</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((quote) => {
                const expired = quote.status === "sent" && quote.validUntil !== null && quote.validUntil < today;
                return (
                  <tr key={quote.id}>
                    <td>
                      <Link href={`/quotes/${quote.id}`} className="link">
                        {quote.number}
                      </Link>
                      <div className="text-xs text-ink-soft">{quote.title}</div>
                    </td>
                    <td className="text-ink-soft">{quote.customerName ?? "In-house"}</td>
                    <td>
                      <Badge tone={QUOTE_STATUS_TONE[quote.status]}>{QUOTE_STATUS_LABEL[quote.status]}</Badge>
                      {quote.status === "approved" && !quote.raisedWorkOrderId && (
                        <div className="mt-1">
                          <Badge tone="blue">No work raised</Badge>
                        </div>
                      )}
                    </td>
                    <td className="num">{formatMoney(quote.totalCents)}</td>
                    <td className="whitespace-nowrap text-ink-soft">
                      {quote.validUntil ? (
                        <span className={expired ? "font-semibold text-warn" : undefined}>
                          {formatDate(quote.validUntil)}
                          {expired && " · expired"}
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
        Showing {rows.length} of {quotes.length}
        {awaiting > 0 && ` · ${awaiting} awaiting a decision`}.
      </p>
    </>
  );
}
