import type { CustomerStatus, InvoiceStatus, LineKind, QuoteStatus, SalesOrderStatus } from "@/db/schema";
import type { BadgeTone } from "@/components/ui";



export const LINE_KIND_LABEL: Record<LineKind, string> = {
  part: "Part",
  labor: "Labor",
  travel: "Travel",
  other: "Other",
};

export const LINE_KINDS: LineKind[] = ["part", "labor", "travel", "other"];

export const CUSTOMER_STATUS_LABEL: Record<CustomerStatus, string> = {
  active: "Active",
  on_hold: "On hold",
  inactive: "Inactive",
};

/**
 * How qualified a technician is in a trade.
 *
 * This lives here rather than beside the form that edits it because every
 * export of a "use client" module becomes a client reference when a Server
 * Component imports it — a plain lookup table comes back as an opaque proxy and
 * every lookup silently returns undefined.
 */
/**
 * Status tones live beside their labels, not in the pages that render them.
 * Both of these were duplicated across a list page and a detail page.
 */
export const CUSTOMER_STATUS_TONE: Record<CustomerStatus, BadgeTone> = {
  active: "green",
  on_hold: "amber",
  inactive: "gray",
};

export const QUOTE_STATUS_TONE: Record<QuoteStatus, BadgeTone> = {
  draft: "gray",
  // Amber rather than blue: a sent quote is waiting on somebody else, and the
  // office needs to see at a glance which ones have gone quiet.
  sent: "amber",
  approved: "green",
  declined: "red",
  cancelled: "gray",
};

export const INVOICE_STATUS_TONE: Record<InvoiceStatus, BadgeTone> = {
  draft: "gray",
  // Amber, not blue: a sent invoice is money you are owed and have not got.
  sent: "amber",
  paid: "green",
  void: "gray",
};

export const SALES_ORDER_STATUS_TONE: Record<SalesOrderStatus, BadgeTone> = {
  draft: "amber",
  ready: "green",
  invoiced: "blue",
  cancelled: "gray",
};

export const TECHNICIAN_LEVEL_LABEL: Record<number, string> = {
  1: "Helper",
  2: "Journeyman",
  3: "Lead",
};

export const TECHNICIAN_LEVELS = [1, 2, 3] as const;
