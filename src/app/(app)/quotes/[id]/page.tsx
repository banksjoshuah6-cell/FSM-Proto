import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatDate, todayIso } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { composeQuoteEmail, QUOTE_STATUS_LABEL, quoteTotals } from "@/lib/domain/quotes";
import { getQuote } from "@/lib/fsm/quotes";
import { LINE_KINDS, LINE_KIND_LABEL, QUOTE_STATUS_TONE } from "@/lib/labels";
import { isUuid } from "@/lib/validation";
import {
  addQuoteLine,
  markQuoteSent,
  raiseWorkOrderFromQuote,
  recordQuoteDecision,
  removeQuoteLine,
  setQuoteStatus,
  updateQuoteLine,
} from "../actions";
import { SendPanel } from "@/components/send-panel";
import { QuoteLineEditor } from "./quote-line-editor";


export const metadata: Metadata = { title: "Quote · Brazely" };

export default async function QuotePage(props: PageProps<"/quotes/[id]">) {
  const ctx = await requireOfficeUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();

  const quote = await getQuote(await getDb(), ctx.orgId, id);
  if (!quote) notFound();

  const manager = can(ctx, "manager");
  // Only a draft is editable: once it has gone out, the customer is deciding on
  // those exact numbers. Revising means pulling it back to draft first.
  const canEdit = manager && quote.status === "draft";
  const totals = quoteTotals(quote.lines);
  const expired = quote.status === "sent" && quote.validUntil !== null && quote.validUntil < todayIso();

  const email = composeQuoteEmail({
    orgName: ctx.orgName,
    number: quote.number,
    title: quote.title,
    summary: quote.summary,
    contactName: "",
    siteName: quote.locationName ?? "",
    validUntil: quote.validUntil ? formatDate(quote.validUntil) : null,
    lines: quote.lines,
  });

  return (
    <>
      <PageHeader
        title={`${quote.number} · ${quote.title}`}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={QUOTE_STATUS_TONE[quote.status]}>{QUOTE_STATUS_LABEL[quote.status]}</Badge>
            {expired && <Badge tone="amber">Past its date</Badge>}
            <span className="text-ink-soft">
              {quote.customerName ?? "In-house"}
              {quote.locationName && ` · ${quote.locationName}`}
              {quote.assetName && ` · ${quote.assetName}`}
            </span>
          </span>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {manager && quote.status === "approved" && !quote.raisedWorkOrderId && (
              <form action={raiseWorkOrderFromQuote.bind(null, quote.id)}>
                <SubmitButton>Raise work order</SubmitButton>
              </form>
            )}
            {manager && quote.status === "sent" && (
              <form action={setQuoteStatus.bind(null, quote.id, "draft")}>
                <SubmitButton variant="secondary">Back to draft</SubmitButton>
              </form>
            )}
          </div>
        }
      />

      {quote.deficiencyId && (
        <p className="mb-4 text-sm text-ink-soft">
          Raised from the write-up{" "}
          <Link href="/deficiencies" className="link">
            {quote.deficiencyTitle ?? "a technician logged"}
          </Link>
          .
        </p>
      )}

      {quote.raisedWorkOrderId && (
        <div className="mb-4 rounded-md bg-ok-pale px-3 py-2 text-sm text-ok">
          Work raised as{" "}
          <Link href={`/work-orders/${quote.raisedWorkOrderId}`} className="link">
            {quote.raisedWorkOrderNumber}
          </Link>
          .
        </div>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Kpi label="Lines" value={totals.lineCount} />
        <Kpi label="Total" value={formatMoney(totals.subtotalCents)} tone="green" />
        <Kpi
          label="Valid until"
          value={quote.validUntil ? formatDate(quote.validUntil) : "—"}
          tone={expired ? "red" : "gray"}
        />
      </div>

      <Card title="What you are quoting for" className="mb-4">
        {quote.summary ? (
          <p className="whitespace-pre-wrap text-sm text-ink">{quote.summary}</p>
        ) : (
          <p className="text-sm text-ink-faint">No covering note yet. The customer sees this first, so it is worth one.</p>
        )}
      </Card>

      <Card title="Lines" className="mb-4">
        {quote.lines.length === 0 ? (
          <EmptyState title="Nothing priced yet">Add what the work will take below.</EmptyState>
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
                {quote.lines.map((line) =>
                  canEdit ? (
                    <QuoteLineEditor
                      key={line.id}
                      line={line}
                      action={updateQuoteLine.bind(null, line.id)}
                      remove={removeQuoteLine.bind(null, line.id)}
                    />
                  ) : (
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
        <Card title="Add a line" className="mb-4">
          <SimpleForm
            action={addQuoteLine.bind(null, quote.id)}
            submitLabel="Add line"
            columns={2}
            fields={[
              { name: "description", label: "What", required: true, placeholder: "Replace condenser fan motor" },
              {
                name: "kind",
                label: "Kind",
                type: "select",
                defaultValue: "part",
                options: LINE_KINDS.map((kind) => ({ value: kind, label: LINE_KIND_LABEL[kind] })),
              },
              { name: "quantity", label: "Quantity", defaultValue: "1", inputMode: "decimal" },
              { name: "unitPrice", label: "Price each ($)", inputMode: "decimal", placeholder: "450" },
            ]}
          />
        </Card>
      )}

      {manager && (quote.status === "draft" || quote.status === "sent") && (
        <Card title="Send it" className="mb-4">
          <p className="mb-3 text-sm text-ink-soft">
            Copy this into an email from your own account. The customer replies to you, and you record what they say
            below — there is no customer login to set up.
          </p>
          <SendPanel subject={email.subject} body={email.body} to={quote.customerEmail ?? ""} disabled={false} />
          <div className="mt-4 border-t border-line pt-4">
            {quote.status === "sent" ? (
              <p className="text-sm text-ink-soft">
                Marked as sent{quote.sentAt && ` on ${formatDate(quote.sentAt.toISOString().slice(0, 10))}`}
                {quote.sentToEmail && ` to ${quote.sentToEmail}`}.
              </p>
            ) : (
              <SimpleForm
                action={markQuoteSent.bind(null, quote.id)}
                submitLabel="Mark as sent"
                inline
                fields={[
                  {
                    name: "sentToEmail",
                    label: "Sent to",
                    type: "email",
                    defaultValue: quote.customerEmail ?? "",
                    placeholder: "name@customer.com",
                  },
                ]}
              />
            )}
          </div>
        </Card>
      )}

      {manager && quote.status === "sent" && (
        <Card title="What did they say?" className="mb-4">
          <p className="mb-3 text-sm text-ink-soft">
            Record the reply here. The name and note are what make the approval worth something months later when the
            invoice is queried.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-md border border-line p-3">
              <h3 className="mb-2 text-sm font-semibold text-ink">They approved it</h3>
              <SimpleForm
                action={recordQuoteDecision.bind(null, quote.id, "approved")}
                submitLabel="Record approval"
                fields={[
                  { name: "decidedByName", label: "Who approved it", placeholder: "Dana Pike" },
                  { name: "decisionNote", label: "Note", placeholder: "Approved by email, 14 Mar" },
                ]}
              />
            </div>
            <div className="rounded-md border border-line p-3">
              <h3 className="mb-2 text-sm font-semibold text-ink">They declined</h3>
              <SimpleForm
                action={recordQuoteDecision.bind(null, quote.id, "declined")}
                submitLabel="Record decline"
                fields={[
                  { name: "decidedByName", label: "Who declined it", placeholder: "Dana Pike" },
                  { name: "decisionNote", label: "Reason", placeholder: "Going with another contractor" },
                ]}
              />
            </div>
          </div>
        </Card>
      )}

      {(quote.status === "approved" || quote.status === "declined") && (
        <Card title="The customer's answer" className="mb-4">
          <p className="text-sm text-ink">
            <strong>{QUOTE_STATUS_LABEL[quote.status]}</strong>
            {quote.decidedByName && ` by ${quote.decidedByName}`}
            {quote.decidedAt && ` on ${formatDate(quote.decidedAt.toISOString().slice(0, 10))}`}.
          </p>
          {quote.decisionNote && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-soft">{quote.decisionNote}</p>}
        </Card>
      )}
    </>
  );
}
