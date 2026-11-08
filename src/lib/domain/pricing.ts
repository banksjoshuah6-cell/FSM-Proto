import type { DeficiencySeverity, DeficiencyStatus, LineKind, SalesOrderStatus } from "../../db/schema";

// What the customer gets charged.
//
// Technicians never see or set a price. They record what they used and how long
// it took; the price is worked out here and the office can override it before
// anything is charged. That keeps commercial decisions in one place and stops
// two technicians quoting the same part differently.

/**
 * The price book holds a fair-price *range*, because its original job was
 * judging other people's quotes. Charging needs one number, and the midpoint is
 * the defensible choice: it is the same figure the quote audit treats as fair,
 * so the company cannot bill above what it tells customers is reasonable.
 */
export function priceFromRange(lowCents: number, highCents: number): number {
  return Math.round((lowCents + highCents) / 2);
}

export interface PriceBookMatch {
  id: string;
  name: string;
  kind: LineKind;
  unit: string;
  lowCents: number;
  highCents: number;
}

export interface RateContext {
  /** The customer's agreed hourly labour rate, if they have one. */
  customerLaborRateCents: number | null;
  /** Fallback hourly rate from the price book. */
  priceBookLaborRateCents: number | null;
  /** Flat charge per trip, if the price book has one. */
  tripChargeCents: number | null;
}

/** Hourly rate to charge for labour: the customer's own rate wins. */
export function laborRate(rates: RateContext): number | null {
  return rates.customerLaborRateCents ?? rates.priceBookLaborRateCents;
}

/**
 * What to charge for travel.
 *
 * A flat trip charge is used when the price book defines one, because that is
 * what most contracts say; otherwise travel is billed at the labour rate.
 * Returns the unit price and the quantity to put on the line, which differ:
 * a trip charge is one unit however long the drive was.
 */
export function travelCharge(minutes: number, rates: RateContext): { quantity: number; unitPriceCents: number } | null {
  if (rates.tripChargeCents !== null) return { quantity: 1, unitPriceCents: rates.tripChargeCents };
  const rate = laborRate(rates);
  if (rate === null) return null;
  return { quantity: hoursFrom(minutes), unitPriceCents: rate };
}

/** Minutes as billable hours, rounded up to the nearest quarter. */
export function hoursFrom(minutes: number): number {
  if (minutes <= 0) return 0;
  return Math.ceil(minutes / 15) / 4;
}

export interface DraftLine {
  kind: LineKind;
  description: string;
  quantity: number;
  unitPriceCents: number;
  priceBookItemId: string | null;
  /** True when nothing could be priced and the office has to decide. */
  needsPricing: boolean;
}

/** Price one part a technician took off the van. */
export function priceParts(
  part: { description: string; quantity: number; kind: LineKind; priceBookItemId: string | null; unitPriceCents: number | null },
  match: PriceBookMatch | null,
): DraftLine {
  // A price already on the record wins: it was either set deliberately or
  // captured when the part was logged.
  if (part.unitPriceCents !== null) {
    return {
      kind: part.kind,
      description: part.description,
      quantity: part.quantity,
      unitPriceCents: part.unitPriceCents,
      priceBookItemId: part.priceBookItemId,
      needsPricing: false,
    };
  }
  if (match) {
    return {
      kind: part.kind,
      description: part.description,
      quantity: part.quantity,
      unitPriceCents: priceFromRange(match.lowCents, match.highCents),
      priceBookItemId: match.id,
      needsPricing: false,
    };
  }
  // Off-book part: it still appears on the sales order at zero, flagged, so the
  // office prices it rather than it quietly going unbilled.
  return {
    kind: part.kind,
    description: part.description,
    quantity: part.quantity,
    unitPriceCents: 0,
    priceBookItemId: null,
    needsPricing: true,
  };
}

export interface TimeTotals {
  travelMinutes: number;
  laborMinutes: number;
}

/** Turn a visit's recorded time into chargeable lines. */
export function priceTime(totals: TimeTotals, rates: RateContext): DraftLine[] {
  const lines: DraftLine[] = [];
  const rate = laborRate(rates);

  if (totals.laborMinutes > 0) {
    lines.push({
      kind: "labor",
      description: "Labour",
      quantity: hoursFrom(totals.laborMinutes),
      unitPriceCents: rate ?? 0,
      priceBookItemId: null,
      needsPricing: rate === null,
    });
  }

  if (totals.travelMinutes > 0) {
    const travel = travelCharge(totals.travelMinutes, rates);
    lines.push({
      kind: "travel",
      description: rates.tripChargeCents !== null ? "Travel (trip charge)" : "Travel",
      quantity: travel?.quantity ?? hoursFrom(totals.travelMinutes),
      unitPriceCents: travel?.unitPriceCents ?? 0,
      priceBookItemId: null,
      needsPricing: travel === null,
    });
  }

  return lines;
}

export interface Chargeable {
  quantity: number;
  unitPriceCents: number;
}

export function lineTotalCents(line: Chargeable): number {
  return Math.round(line.quantity * line.unitPriceCents);
}

export function sumLines(lines: Chargeable[]): number {
  return lines.reduce((total, line) => total + lineTotalCents(line), 0);
}

/** Totals split the way an office reads them. */
export function salesOrderTotals(lines: (Chargeable & { kind: LineKind })[]) {
  const of = (kind: LineKind) => sumLines(lines.filter((l) => l.kind === kind));
  return {
    partsCents: of("part"),
    laborCents: of("labor"),
    travelCents: of("travel"),
    otherCents: of("other"),
    totalCents: sumLines(lines),
  };
}

/** Is the job about to run past what the customer authorised? */
export function exceedsNotToExceed(totalCents: number, nteCents: number | null): boolean {
  return nteCents !== null && totalCents > nteCents;
}

export const SALES_ORDER_NUMBER_BASE = 1000;

export function formatSalesOrderNumber(seq: number): string {
  return `SO-${SALES_ORDER_NUMBER_BASE + seq}`;
}

export const SALES_ORDER_STATUS_LABEL: Record<SalesOrderStatus, string> = {
  draft: "Draft",
  ready: "Ready to charge",
  invoiced: "Charged",
  cancelled: "Cancelled",
};

// --- deficiencies ----------------------------------------------------------

export const DEFICIENCY_SEVERITY_LABEL: Record<DeficiencySeverity, string> = {
  safety: "Safety",
  failing: "Failing now",
  worn: "Worn",
  advisory: "Advisory",
};

export const DEFICIENCY_SEVERITY_TONE: Record<DeficiencySeverity, "red" | "amber" | "blue" | "gray"> = {
  safety: "red",
  failing: "red",
  worn: "amber",
  advisory: "gray",
};

/** Most urgent first: this is the order the office triage queue is read in. */
export const DEFICIENCY_SEVERITY_RANK: Record<DeficiencySeverity, number> = {
  safety: 0,
  failing: 1,
  worn: 2,
  advisory: 3,
};

export const DEFICIENCY_STATUS_LABEL: Record<DeficiencyStatus, string> = {
  open: "Needs triage",
  quoted: "Quoted",
  approved: "Approved",
  declined: "Customer declined",
  scheduled: "Work raised",
  resolved: "Resolved",
  dismissed: "Dismissed",
};

/** Statuses still needing someone to do something. */
export const OPEN_DEFICIENCY_STATUSES: readonly DeficiencyStatus[] = ["open", "quoted", "approved"];

export function isDeficiencyOpen(status: DeficiencyStatus): boolean {
  return OPEN_DEFICIENCY_STATUSES.includes(status);
}

/**
 * What the office may do with a deficiency next. Keeping this here rather than
 * in the page means the buttons offered and the transitions allowed cannot
 * disagree.
 */
export function nextDeficiencyStatuses(status: DeficiencyStatus): DeficiencyStatus[] {
  switch (status) {
    case "open":
      return ["quoted", "scheduled", "dismissed"];
    case "quoted":
      return ["approved", "declined", "dismissed"];
    case "approved":
      return ["scheduled", "dismissed"];
    case "scheduled":
      return ["resolved", "dismissed"];
    case "declined":
      return ["quoted", "dismissed"];
    default:
      return [];
  }
}

export function canTransitionDeficiency(from: DeficiencyStatus, to: DeficiencyStatus): boolean {
  if (from === to) return true;
  return nextDeficiencyStatuses(from).includes(to);
}
