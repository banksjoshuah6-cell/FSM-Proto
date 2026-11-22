import type { LineKind, QuoteStatus } from "@/db/schema";
import { describePart, type ProposedPart } from "@/lib/domain/deficiency-parts";
import { formatMoney } from "@/lib/domain/money";
import { lineTotalCents, type Chargeable } from "@/lib/domain/pricing";

// Quoting: what the office offers to do, and what the customer said back.
//
// Everything here is pure, so the rules can be tested without a database or a
// browser. The one piece worth that treatment most is composeQuoteEmail: the
// quote leaves this app as text somebody pastes into their own mail client, so
// that text *is* the feature, and it should not be assembled inside a React
// component where nothing can check it.

export const QUOTE_NUMBER_BASE = 1000;

export function formatQuoteNumber(seq: number): string {
  return `QT-${QUOTE_NUMBER_BASE + seq}`;
}

export const QUOTE_STATUS_LABEL: Record<QuoteStatus, string> = {
  draft: "Draft",
  sent: "Awaiting decision",
  approved: "Approved",
  declined: "Declined",
  cancelled: "Cancelled",
};

/**
 * What may happen to a quote next.
 *
 * Kept here rather than in the page so the buttons offered and the transitions
 * allowed cannot drift apart — the same arrangement the deficiency queue uses.
 *
 * A sent quote can go back to draft: the customer rings up and asks for a
 * different scope far more often than they approve the first thing you send,
 * and the alternative is cancelling it and retyping the whole thing. A decided
 * quote cannot be re-decided, because by then it is a record of what somebody
 * agreed to; raise a new quote instead.
 */
export function nextQuoteStatuses(status: QuoteStatus): QuoteStatus[] {
  switch (status) {
    case "draft":
      return ["sent", "cancelled"];
    case "sent":
      return ["approved", "declined", "draft", "cancelled"];
    case "declined":
      return ["cancelled"];
    default:
      return [];
  }
}

export function canTransitionQuote(from: QuoteStatus, to: QuoteStatus): boolean {
  if (from === to) return true;
  return nextQuoteStatuses(from).includes(to);
}

/** A quote still waiting on somebody. */
export function isQuoteOpen(status: QuoteStatus): boolean {
  return status === "draft" || status === "sent";
}

export interface QuoteTotals {
  subtotalCents: number;
  lineCount: number;
}

export function quoteTotals(lines: Chargeable[]): QuoteTotals {
  return {
    subtotalCents: lines.reduce((total, line) => total + lineTotalCents(line), 0),
    lineCount: lines.length,
  };
}

export interface QuoteLineDraft {
  kind: LineKind;
  description: string;
  quantity: number;
  unitPriceCents: number;
}

/**
 * The lines a write-up becomes when the office quotes it.
 *
 * Each part the technician looked up gets its own line, carrying the number
 * they found it under. That is the point: a customer deciding on "$3,150 of
 * work" has nothing to agree or object to, whereas a list naming the float
 * switch and the hours is something they can read, question, and approve.
 *
 * Labour comes across as hours, priced at the customer's rate rather than
 * anything the technician typed — what they estimate is time, and what it is
 * worth is the office's call. With no rate on file the line lands at zero for
 * the office to price, which is visible on the quote rather than silently
 * dropped.
 *
 * The single rough-cost line is the fallback for a write-up with neither parts
 * nor hours, which is how every write-up looked before this existed.
 */
export function quoteLinesFromDeficiency(
  deficiency: {
    title: string;
    proposedParts: ProposedPart[];
    estimatedLaborMinutes: number | null;
    estimateCents: number | null;
  },
  laborRateCents: number | null,
): QuoteLineDraft[] {
  const lines: QuoteLineDraft[] = deficiency.proposedParts.map((part) => ({
    kind: "part" as const,
    description: describePart(part),
    quantity: part.quantity,
    unitPriceCents: part.unitCostCents,
  }));

  if (deficiency.estimatedLaborMinutes && deficiency.estimatedLaborMinutes > 0) {
    lines.push({
      kind: "labor",
      description: "Labour (estimated)",
      // Rounded to a sensible fraction of an hour: 1.75, not 1.7499999.
      quantity: Math.round((deficiency.estimatedLaborMinutes / 60) * 100) / 100,
      unitPriceCents: laborRateCents ?? 0,
    });
  }

  if (lines.length === 0 && deficiency.estimateCents !== null) {
    lines.push({ kind: "other", description: deficiency.title, quantity: 1, unitPriceCents: deficiency.estimateCents });
  }

  return lines;
}

export interface QuoteEmailInput {
  orgName: string;
  number: string;
  title: string;
  /** The covering note. Shown first, because it is the only part written for this customer. */
  summary: string;
  contactName: string;
  siteName: string;
  validUntil: string | null;
  lines: (Chargeable & { description: string })[];
}

export interface QuoteEmail {
  subject: string;
  body: string;
}

/**
 * The quote as an email, ready to paste into a mail client.
 *
 * Deliberately plain text. It has to survive being pasted into Outlook, Gmail
 * and whatever the owner has on their phone without carrying markup that turns
 * into visible tags, and the customer may well be reading it on a phone at a
 * loading dock.
 *
 * The closing line asks for a reply, because a reply is the whole approval
 * mechanism: there is no portal and no magic link, so "yes" arriving in the
 * inbox is the signature, and whoever reads it records the decision here.
 *
 * Money is formatted exactly, to the cent. The rest of the app rounds to whole
 * dollars because it is reading figures at a glance, but this is the number a
 * customer is agreeing to pay: rounding $1,850.49 to "$1,850" in the email and
 * then invoicing the real amount is how a quote turns into an argument.
 */
export function composeQuoteEmail(input: QuoteEmailInput): QuoteEmail {
  const { subtotalCents } = quoteTotals(input.lines);
  const greeting = input.contactName.trim() ? `Hello ${input.contactName.trim()},` : "Hello,";

  const where = input.siteName.trim() ? ` at ${input.siteName.trim()}` : "";
  const opening = `Here is our quote for ${input.title}${where}.`;

  const lines = input.lines.map((line) => {
    // Quantity only when it is not a plain one, so a single item does not read
    // as "1 x Replace compressor" in a document a customer is deciding on.
    const quantity = line.quantity === 1 ? "" : `${trimNumber(line.quantity)} x `;
    return `  - ${quantity}${line.description}: ${formatMoney(lineTotalCents(line), { exact: true })}`;
  });

  const body = [
    greeting,
    "",
    opening,
    ...(input.summary.trim() ? ["", input.summary.trim()] : []),
    "",
    ...(lines.length ? [...lines, "", `Total: ${formatMoney(subtotalCents, { exact: true })}`] : ["Total: see attached."]),
    ...(input.validUntil ? ["", `This quote is valid until ${input.validUntil}.`] : []),
    "",
    "Reply to this email to approve the work and we will get it booked in, or let us know if you would like anything changed.",
    "",
    "Thanks,",
    input.orgName,
  ].join("\n");

  return { subject: `${input.number} - ${input.title} - ${input.orgName}`, body };
}

/** 1.5 rather than 1.50, and 2 rather than 2.0. */
function trimNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}
