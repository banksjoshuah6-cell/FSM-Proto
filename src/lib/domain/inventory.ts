import type { StockLocationKind, StockMoveReason } from "@/db/schema";

// Stock arithmetic, with no database in it.
//
// On hand is the sum of every movement, never a stored number. The whole reason
// stock is a ledger is that a technician's consumption arrives through an
// offline sync: it may replay, and it may land hours after the part was fitted.
// Folding a list of signed movements gives the same answer whatever order they
// turn up in, which a counter being incremented and decremented does not.

export const STOCK_LOCATION_KIND_LABEL: Record<StockLocationKind, string> = {
  warehouse: "Warehouse",
  van: "Van",
};

export const STOCK_MOVE_REASON_LABEL: Record<StockMoveReason, string> = {
  receipt: "Received",
  transfer: "Transfer",
  consumption: "Used on a job",
  correction: "Correction",
  adjustment: "Count adjustment",
};

export interface Movement {
  stockLocationId: string;
  priceBookItemId: string;
  quantity: number;
}

/** On hand for one item in one place. */
export interface Balance {
  stockLocationId: string;
  priceBookItemId: string;
  quantity: number;
}

const key = (m: Movement) => `${m.stockLocationId}\u0000${m.priceBookItemId}`;

export function foldBalances(movements: Movement[]): Balance[] {
  const totals = new Map<string, Balance>();
  for (const movement of movements) {
    const existing = totals.get(key(movement));
    if (existing) existing.quantity += movement.quantity;
    else
      totals.set(key(movement), {
        stockLocationId: movement.stockLocationId,
        priceBookItemId: movement.priceBookItemId,
        quantity: movement.quantity,
      });
  }
  // Rounded on the way out: quantities are double precision so a half-hour or a
  // 0.1 of a reel is expressible, and repeated addition of those leaves the
  // usual binary dust. A balance that reads 2.9999999996 is a bug report.
  for (const balance of totals.values()) balance.quantity = round(balance.quantity);
  return [...totals.values()];
}

/** Four decimal places: enough for any sane unit, short of float noise. */
export function round(quantity: number): number {
  return Math.round(quantity * 10_000) / 10_000;
}

export function totalForItem(balances: Balance[], priceBookItemId: string): number {
  return round(
    balances.filter((b) => b.priceBookItemId === priceBookItemId).reduce((total, b) => total + b.quantity, 0),
  );
}

/**
 * Places holding less than nothing.
 *
 * A negative balance is not an error to be prevented — it is the system telling
 * the truth about a count that was already wrong. A technician fitted a part
 * the van was not recorded as having, which means the van's figure was stale,
 * not that the work did not happen. Surfacing them is the point.
 */
export function negativeBalances(balances: Balance[]): Balance[] {
  return balances.filter((b) => b.quantity < 0);
}

/** What the stock in one place is worth, for the places a cost is known. */
export function valueOf(balances: { quantity: number; unitCostCents: number | null }[]): number {
  return balances.reduce(
    (total, b) => total + (b.unitCostCents === null ? 0 : Math.round(b.quantity * b.unitCostCents)),
    0,
  );
}

/**
 * The two halves of a transfer.
 *
 * One act, two rows, deliberately: a movement belongs to exactly one place, and
 * giving a transfer a single row with a "from" and a "to" would make every
 * balance query special-case it. They share a transferGroupId so the history
 * can still show them as one thing.
 */
export function transferPair(input: {
  fromStockLocationId: string;
  toStockLocationId: string;
  priceBookItemId: string;
  quantity: number;
}): { stockLocationId: string; priceBookItemId: string; quantity: number }[] {
  const quantity = round(Math.abs(input.quantity));
  return [
    { stockLocationId: input.fromStockLocationId, priceBookItemId: input.priceBookItemId, quantity: -quantity },
    { stockLocationId: input.toStockLocationId, priceBookItemId: input.priceBookItemId, quantity },
  ];
}
