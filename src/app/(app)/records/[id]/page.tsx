import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { CopyButton } from "@/components/copy-button";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { Badge, Card, Notice, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { lineStatus } from "@/lib/domain/benchmark";
import { formatDate, isoDateOf } from "@/lib/domain/dates";
import { centsToInput, formatMoney } from "@/lib/domain/money";
import { LINE_KIND_LABEL } from "@/lib/labels";
import { loadRecords } from "@/lib/queries";
import { isUuid } from "@/lib/validation";
import {
  challengeQuote,
  decideQuote,
  deleteRecord,
  logRevisedPrice,
  markInvoicePaid,
  resolveWarrantyClaim,
  setLineBenchmark,
  startWarrantyClaim,
} from "../actions";
import { RecordStatusBadge } from "../record-badges";
import { ClaimOutcomeForm, LineBenchmarkForm, RevisedPriceForm } from "./record-forms";

export const metadata: Metadata = { title: "Quote or invoice · Brazely" };

export default async function RecordPage(props: PageProps<"/records/[id]">) {
  const ctx = await requireUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();
  const [item] = await loadRecords(await getDb(), ctx.orgId, { recordId: id });
  if (!item) notFound();

  const { record, asset, lines, audit, coveredBy } = item;
  const isQuote = record.kind === "quote";
  const pending = isQuote && record.status === "pending";
  const canAct = can(ctx, "manager");
  const negotiated = record.originalTotalCents - record.totalCents;
  const overLines = lines.filter((l) => lineStatus(l).status === "over");

  const challengeMessage =
    record.challengeTargetCents !== null
      ? [
          `Hi ${record.vendorName},`,
          "",
          `We reviewed ${record.docNumber ? `quote #${record.docNumber}` : "your quote"} (${formatMoney(record.originalTotalCents, { exact: true })}) for the ${asset.name}${asset.locationName ? ` at ${asset.locationName}` : ""}.`,
          overLines.length
            ? `Compared with typical parts pricing and labor hours, these lines are above the usual range:\n${overLines
                .map((l) => `• ${l.description}: quoted ${formatMoney(l.amountCents)}, typical ${formatMoney(l.benchLowCents)}–${formatMoney(l.benchHighCents)}`)
                .join("\n")}`
            : "The total is above the typical range for this work.",
          "",
          `Could you send a revised quote at or below ${formatMoney(record.challengeTargetCents)}?`,
          "",
          "Thanks,",
          ctx.userName,
        ].join("\n")
      : null;

  return (
    <>
      <Link href={`/assets/${asset.id}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-soft hover:text-ink">
        <Icon name="back" size={14} /> {asset.name}
      </Link>
      <PageHeader
        title={`${record.vendorName} ${isQuote ? "quote" : "invoice"}${record.docNumber ? ` #${record.docNumber}` : ""}`}
        subtitle={`${asset.name}${asset.locationName ? ` · ${asset.locationName}` : ""} · ${formatDate(record.issuedOn)}`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <RecordStatusBadge kind={record.kind} status={record.status} />
        {isQuote && audit.hasBenchmark && (audit.overCents > 0 ? <Badge tone="red">{audit.overPct}% above fair price</Badge> : <Badge tone="green">Within fair price</Badge>)}
        {record.challengedAt && <Badge tone="blue">Challenged {formatDate(isoDateOf(record.challengedAt))}</Badge>}
        {record.warrantyClaim !== "none" && <Badge tone={record.warrantyClaim === "recovered" ? "green" : record.warrantyClaim === "denied" ? "gray" : "amber"}>Warranty claim: {record.warrantyClaim}</Badge>}
      </div>

      {coveredBy.length > 0 && record.warrantyClaim === "none" && (
        <div className="mb-4">
          <Notice tone="amber">
            <strong>Check warranty before {isQuote ? "approving" : "paying"}.</strong> The {coveredBy.map((t) => t.component).join(" and ")} coverage was active on{" "}
            {formatDate(record.issuedOn)} (through {formatDate(coveredBy[0].expiresOn)}) and this work mentions it.
          </Notice>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="card">
              <div className="text-xs text-ink-soft">{negotiated > 0 ? "Current total" : "Total"}</div>
              <div className="mt-1 font-mono text-2xl tabular-nums">{formatMoney(record.totalCents, { exact: true })}</div>
              {negotiated > 0 && <div className="text-xs text-ok">Down {formatMoney(negotiated)} from {formatMoney(record.originalTotalCents)}</div>}
            </div>
            <div className="card">
              <div className="text-xs text-ink-soft">Fair price range</div>
              <div className="mt-1 font-mono text-2xl tabular-nums">{audit.hasBenchmark ? `${formatMoney(audit.benchLowCents)}–${formatMoney(audit.benchHighCents)}` : "—"}</div>
              {audit.unbenchmarkedCents > 0 && <div className="text-xs text-ink-soft">{formatMoney(audit.unbenchmarkedCents)} of lines have no range</div>}
            </div>
            <div className="card">
              <div className="text-xs text-ink-soft">Above fair price</div>
              <div className={`mt-1 font-mono text-2xl tabular-nums ${audit.overCents > 0 ? "text-bad" : "text-ok"}`}>{audit.hasBenchmark ? formatMoney(audit.overCents) : "—"}</div>
              {audit.flaggedLines > 0 && <div className="text-xs text-ink-soft">{audit.flaggedLines} line{audit.flaggedLines === 1 ? "" : "s"} over range</div>}
            </div>
          </div>

          {record.description && (
            <Card title="Work description">
              <p className="text-sm">{record.description}</p>
            </Card>
          )}

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Line item</th>
                  <th>Type</th>
                  <th className="num">Qty</th>
                  <th className="num">Quoted</th>
                  <th className="num">Fair range</th>
                  <th className="num">Variance</th>
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 && (
                  <tr>
                    <td colSpan={6} className="text-center text-sm text-ink-soft">
                      No line items; only the total was recorded.
                    </td>
                  </tr>
                )}
                {lines.map((line) => {
                  const s = lineStatus(line);
                  return (
                    <tr key={line.id}>
                      <td>
                        {line.description}
                        {line.benchSource && <div className="text-[11px] text-ink-faint">{line.benchSource === "manual" ? "Range set by hand" : "Range from price book"}</div>}
                      </td>
                      <td className="text-ink-soft">{LINE_KIND_LABEL[line.kind]}</td>
                      <td className="num">{line.quantity}</td>
                      <td className="num">{formatMoney(line.amountCents, { exact: true })}</td>
                      <td className="num text-ink-soft">
                        {s.status === "no_benchmark" ? "—" : `${formatMoney(line.benchLowCents)}–${formatMoney(line.benchHighCents)}`}
                        {canAct && (
                          <div>
                            <LineBenchmarkForm
                              action={setLineBenchmark.bind(null, line.id)}
                              initialLow={centsToInput(line.benchLowCents)}
                              initialHigh={centsToInput(line.benchHighCents)}
                            />
                          </div>
                        )}
                      </td>
                      <td className="num">
                        {s.status === "over" && <span className="font-semibold text-bad">+{formatMoney(s.overCents)}</span>}
                        {s.status === "in_range" && <span className="text-ok">In range</span>}
                        {s.status === "under" && <span className="text-ink-soft">Below range</span>}
                        {s.status === "no_benchmark" && <span className="text-ink-faint">No range</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-4">
          {canAct && pending && (
            <Card title="Decision">
              <div className="flex flex-wrap gap-2">
                <form action={decideQuote.bind(null, record.id, "approved")}>
                  <SubmitButton
                    variant="success"
                    confirm={`Approve ${formatMoney(record.totalCents)} of work from ${record.vendorName}?${coveredBy.length && record.warrantyClaim === "none" ? " This work may be under warranty." : ""}`}
                  >
                    Approve
                  </SubmitButton>
                </form>
                <form action={decideQuote.bind(null, record.id, "declined")}>
                  <SubmitButton variant="danger" confirm="Decline this quote?">
                    Decline
                  </SubmitButton>
                </form>
                {audit.overCents > 0 && !record.challengedAt && (
                  <form action={challengeQuote.bind(null, record.id)}>
                    <SubmitButton variant="accent">Challenge quote</SubmitButton>
                  </form>
                )}
              </div>
            </Card>
          )}

          {canAct && record.kind === "invoice" && record.status === "unpaid" && (
            <Card title="Payment">
              <form action={markInvoicePaid.bind(null, record.id)}>
                <SubmitButton variant="success" confirm={`Mark ${formatMoney(record.totalCents)} as paid?`}>
                  Mark paid
                </SubmitButton>
              </form>
            </Card>
          )}

          {challengeMessage && (
            <Card title="Message to the vendor">
              <textarea readOnly rows={12} className="input text-xs" value={challengeMessage} />
              <div className="mt-2">
                <CopyButton text={challengeMessage} label="Copy message" />
              </div>
            </Card>
          )}

          {canAct && pending && (
            <Card title="Vendor revised the price?">
              <p className="mb-3 text-xs text-ink-soft">Enter the new total. The difference goes into the savings ledger automatically.</p>
              <RevisedPriceForm action={logRevisedPrice.bind(null, record.id)} />
            </Card>
          )}

          {canAct && (
            <Card title="Warranty">
              {record.warrantyClaim === "none" && (
                <>
                  <p className="mb-3 text-xs text-ink-soft">
                    {coveredBy.length ? "This work looks covered. File a claim with the manufacturer, then record the outcome here." : "If you think this work is covered, track the claim here."}
                  </p>
                  <form action={startWarrantyClaim.bind(null, record.id)}>
                    <SubmitButton variant="secondary">Start warranty claim</SubmitButton>
                  </form>
                </>
              )}
              {record.warrantyClaim === "submitted" && <ClaimOutcomeForm action={resolveWarrantyClaim.bind(null, record.id)} />}
              {record.warrantyClaim === "recovered" && <p className="text-sm text-ok">Recovered. See the savings ledger for the amount.</p>}
              {record.warrantyClaim === "denied" && <p className="text-sm text-ink-soft">The claim was denied.</p>}
            </Card>
          )}

          {can(ctx, "admin") && (
            <form action={deleteRecord.bind(null, record.id)}>
              <SubmitButton variant="danger" confirm="Delete this record and its line items? Savings already logged stay in the ledger.">
                Delete record
              </SubmitButton>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
