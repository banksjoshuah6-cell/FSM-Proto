import type { InvoiceStatus, InvoiceTerms } from "@/db/schema";
import { addDays } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { lineTotalCents, type Chargeable } from "@/lib/domain/pricing";

// Invoicing, with no database in it.
//
// The same arrangement quoting uses: the document leaves this app as text
// somebody pastes into their own mail client, so composing that text is the
// feature and belongs somewhere it can be tested, not inside a component.

export const INVOICE_NUMBER_BASE = 1000;

export function formatInvoiceNumber(seq: number): string {
  return `INV-${INVOICE_NUMBER_BASE + seq}`;
}

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: "Draft",
  sent: "Awaiting payment",
  paid: "Paid",
  void: "Void",
};

export const INVOICE_TERMS_LABEL: Record<InvoiceTerms, string> = {
  on_receipt: "Due on receipt",
  net_7: "Net 7",
  net_15: "Net 15",
  net_30: "Net 30",
  net_60: "Net 60",
};

const TERM_DAYS: Record<InvoiceTerms, number> = {
  on_receipt: 0,
  net_7: 7,
  net_15: 15,
  net_30: 30,
  net_60: 60,
};

/** The day payment is due, counted from the day it was issued. */
export function dueDateFor(issuedOn: string, terms: InvoiceTerms): string {
  return addDays(issuedOn, TERM_DAYS[terms]);
}

/**
 * What may happen to an invoice next.
 *
 * A paid invoice is the end of it. Voiding is available right up to payment,
 * because an invoice sent in error has to be withdrawable, but a paid one is a
 * record of money that moved and cannot be made to have not happened.
 */
export function nextInvoiceStatuses(status: InvoiceStatus): InvoiceStatus[] {
  switch (status) {
    case "draft":
      return ["sent", "void"];
    case "sent":
      return ["paid", "draft", "void"];
    default:
      return [];
  }
}

export function canTransitionInvoice(from: InvoiceStatus, to: InvoiceStatus): boolean {
  if (from === to) return true;
  return nextInvoiceStatuses(from).includes(to);
}

/** Still owed: issued, not paid, not withdrawn. */
export function isInvoiceOutstanding(status: InvoiceStatus): boolean {
  return status === "sent";
}

/**
 * Late, and by how much.
 *
 * Only a sent invoice can be overdue. A draft has not been asked for yet, and
 * a paid one cannot be late however long it took.
 */
export function daysOverdue(
  invoice: { status: InvoiceStatus; dueOn: string | null },
  today: string,
): number {
  if (!isInvoiceOutstanding(invoice.status) || !invoice.dueOn) return 0;
  if (invoice.dueOn >= today) return 0;
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${invoice.dueOn}T00:00:00Z`)) / 86_400_000);
}

export interface InvoiceJob {
  /** "WO-1042 — Walk-in cooler not holding", so the customer knows what they are paying for. */
  heading: string;
  lines: (Chargeable & { description: string })[];
}

export function invoiceTotalCents(jobs: InvoiceJob[]): number {
  return jobs.reduce(
    (total, job) => total + job.lines.reduce((sum, line) => sum + lineTotalCents(line), 0),
    0,
  );
}

export interface InvoiceEmailInput {
  orgName: string;
  number: string;
  customerName: string;
  issuedOn: string;
  dueOn: string;
  terms: InvoiceTerms;
  notes: string;
  jobs: InvoiceJob[];
}

export interface InvoiceEmail {
  subject: string;
  body: string;
}

/**
 * The invoice as an email, ready to paste into a mail client.
 *
 * Grouped by job rather than one flat list of lines. An invoice covering a
 * property manager's twelve sites is unreadable as thirty-one lines in a row;
 * the question they are actually asking is "what is this charge for", and the
 * work order heading answers it.
 *
 * Plain text, and money to the cent — this is a figure somebody is being asked
 * to pay, and the whole-dollar rounding used elsewhere in the app would
 * misstate it.
 */
export function composeInvoiceEmail(input: InvoiceEmailInput): InvoiceEmail {
  const total = invoiceTotalCents(input.jobs);
  const body: string[] = [`Hello ${input.customerName},`, "", `Invoice ${input.number} from ${input.orgName}.`];

  for (const job of input.jobs) {
    body.push("", job.heading);
    for (const line of job.lines) {
      const quantity = line.quantity === 1 ? "" : `${trimNumber(line.quantity)} x `;
      body.push(`  - ${quantity}${line.description}: ${formatMoney(lineTotalCents(line), { exact: true })}`);
    }
  }

  body.push("", `Total due: ${formatMoney(total, { exact: true })}`);
  body.push(
    input.terms === "on_receipt"
      ? `Payment is due on receipt.`
      : `${INVOICE_TERMS_LABEL[input.terms]} — payment is due by ${input.dueOn}.`,
  );
  if (input.notes.trim()) body.push("", input.notes.trim());
  body.push("", "Thanks,", input.orgName);

  return {
    subject: `Invoice ${input.number} - ${input.orgName} - ${formatMoney(total, { exact: true })}`,
    body: body.join("\n"),
  };
}

/** 1.5 rather than 1.50, and 2 rather than 2.0. */
function trimNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}
