import { describe, expect, it } from "vitest";
import type { DeficiencyStatus } from "../../db/schema";
import {
  canTransitionDeficiency,
  DEFICIENCY_SEVERITY_RANK,
  exceedsNotToExceed,
  formatSalesOrderNumber,
  hoursFrom,
  isDeficiencyOpen,
  laborRate,
  lineTotalCents,
  nextDeficiencyStatuses,
  priceFromRange,
  priceParts,
  priceTime,
  salesOrderTotals,
  sumLines,
  travelCharge,
  type PriceBookMatch,
  type RateContext,
} from "./pricing";

const rates = (over: Partial<RateContext> = {}): RateContext => ({
  customerLaborRateCents: null,
  priceBookLaborRateCents: null,
  tripChargeCents: null,
  ...over,
});

describe("pricing: rates", () => {
  it("charges the midpoint of the price book's fair range", () => {
    // The same number the quote audit calls fair, so the company never bills
    // above what it tells customers is reasonable.
    expect(priceFromRange(10000, 20000)).toBe(15000);
    expect(priceFromRange(14500, 14500)).toBe(14500);
    expect(priceFromRange(101, 102)).toBe(102);
  });

  it("prefers the customer's agreed labour rate over the price book", () => {
    expect(laborRate(rates({ customerLaborRateCents: 14500, priceBookLaborRateCents: 12000 }))).toBe(14500);
    expect(laborRate(rates({ priceBookLaborRateCents: 12000 }))).toBe(12000);
    expect(laborRate(rates())).toBeNull();
  });

  it("rounds billable time up to the next quarter hour", () => {
    expect(hoursFrom(0)).toBe(0);
    expect(hoursFrom(1)).toBe(0.25);
    expect(hoursFrom(15)).toBe(0.25);
    expect(hoursFrom(16)).toBe(0.5);
    expect(hoursFrom(90)).toBe(1.5);
    expect(hoursFrom(120)).toBe(2);
    expect(hoursFrom(-5)).toBe(0);
  });
});

describe("pricing: travel", () => {
  it("bills a flat trip charge when the price book has one, whatever the drive took", () => {
    const short = travelCharge(10, rates({ tripChargeCents: 9500, priceBookLaborRateCents: 12000 }));
    const long = travelCharge(75, rates({ tripChargeCents: 9500, priceBookLaborRateCents: 12000 }));
    expect(short).toEqual({ quantity: 1, unitPriceCents: 9500 });
    expect(long).toEqual(short);
  });

  it("falls back to billing travel by the hour", () => {
    expect(travelCharge(30, rates({ priceBookLaborRateCents: 12000 }))).toEqual({ quantity: 0.5, unitPriceCents: 12000 });
  });

  it("gives up rather than guessing when there is no rate at all", () => {
    expect(travelCharge(30, rates())).toBeNull();
  });
});

describe("pricing: parts off the van", () => {
  const match: PriceBookMatch = { id: "pb1", name: "Contactor 40A", kind: "part", unit: "each", lowCents: 12000, highCents: 17600 };
  const part = {
    description: "Contactor 40A",
    quantity: 2,
    kind: "part" as const,
    priceBookItemId: null,
    unitPriceCents: null as number | null,
  };

  it("prices from the matched price book entry", () => {
    const line = priceParts(part, match);
    expect(line.unitPriceCents).toBe(14800);
    expect(line.priceBookItemId).toBe("pb1");
    expect(line.needsPricing).toBe(false);
    expect(lineTotalCents(line)).toBe(29600);
  });

  it("keeps a price already recorded against the part", () => {
    const line = priceParts({ ...part, unitPriceCents: 9900 }, match);
    expect(line.unitPriceCents).toBe(9900);
    expect(line.needsPricing).toBe(false);
  });

  it("still lists an off-book part, flagged, rather than letting it go unbilled", () => {
    const line = priceParts({ ...part, description: "Odd bracket" }, null);
    expect(line.unitPriceCents).toBe(0);
    expect(line.needsPricing).toBe(true);
    expect(line.description).toBe("Odd bracket");
    expect(line.quantity).toBe(2);
  });
});

describe("pricing: a visit's time", () => {
  it("bills labour and travel as separate lines", () => {
    const lines = priceTime({ laborMinutes: 120, travelMinutes: 30 }, rates({ customerLaborRateCents: 14500 }));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: "labor", quantity: 2, unitPriceCents: 14500 });
    expect(lines[1]).toMatchObject({ kind: "travel", quantity: 0.5, unitPriceCents: 14500 });
  });

  it("uses the trip charge for travel when there is one", () => {
    const lines = priceTime({ laborMinutes: 60, travelMinutes: 45 }, rates({ customerLaborRateCents: 14500, tripChargeCents: 9500 }));
    expect(lines[1]).toMatchObject({ kind: "travel", quantity: 1, unitPriceCents: 9500 });
    expect(lines[1].description).toContain("trip charge");
  });

  it("produces nothing for time that was never recorded", () => {
    expect(priceTime({ laborMinutes: 0, travelMinutes: 0 }, rates({ customerLaborRateCents: 14500 }))).toEqual([]);
  });

  it("never bills a break: it is not in the totals it is given", () => {
    // rollupVisitTime excludes breaks before pricing ever sees them.
    const lines = priceTime({ laborMinutes: 120, travelMinutes: 0 }, rates({ customerLaborRateCents: 14500 }));
    expect(lines).toHaveLength(1);
    expect(lines[0].kind).toBe("labor");
  });

  it("flags time it cannot price instead of charging zero silently", () => {
    const lines = priceTime({ laborMinutes: 60, travelMinutes: 15 }, rates());
    expect(lines.every((l) => l.needsPricing)).toBe(true);
    expect(lines.every((l) => l.unitPriceCents === 0)).toBe(true);
  });
});

describe("pricing: totals", () => {
  const lines = [
    { kind: "part" as const, quantity: 2, unitPriceCents: 14800 },
    { kind: "labor" as const, quantity: 2, unitPriceCents: 14500 },
    { kind: "travel" as const, quantity: 1, unitPriceCents: 9500 },
  ];

  it("splits the total the way an office reads it", () => {
    expect(salesOrderTotals(lines)).toEqual({
      partsCents: 29600,
      laborCents: 29000,
      travelCents: 9500,
      otherCents: 0,
      totalCents: 68100,
    });
  });

  it("rounds a fractional quantity to whole cents", () => {
    expect(lineTotalCents({ quantity: 0.25, unitPriceCents: 14500 })).toBe(3625);
    expect(lineTotalCents({ quantity: 1.5, unitPriceCents: 333 })).toBe(500);
  });

  it("is zero for an empty sales order", () => {
    expect(sumLines([])).toBe(0);
    expect(salesOrderTotals([]).totalCents).toBe(0);
  });

  it("notices when the job has run past what the customer authorised", () => {
    expect(exceedsNotToExceed(68100, 50000)).toBe(true);
    expect(exceedsNotToExceed(68100, 70000)).toBe(false);
    expect(exceedsNotToExceed(68100, null)).toBe(false);
    // Exactly at the ceiling is still within it.
    expect(exceedsNotToExceed(50000, 50000)).toBe(false);
  });

  it("numbers sales orders from SO-1001", () => {
    expect(formatSalesOrderNumber(1)).toBe("SO-1001");
    expect(formatSalesOrderNumber(42)).toBe("SO-1042");
  });
});

describe("deficiencies", () => {
  const ALL: DeficiencyStatus[] = ["open", "quoted", "approved", "declined", "scheduled", "resolved", "dismissed"];

  it("reads safety first and advisory last", () => {
    const order = (["advisory", "safety", "worn", "failing"] as const)
      .slice()
      .sort((a, b) => DEFICIENCY_SEVERITY_RANK[a] - DEFICIENCY_SEVERITY_RANK[b]);
    expect(order).toEqual(["safety", "failing", "worn", "advisory"]);
  });

  it("counts anything still needing a decision as open", () => {
    expect(isDeficiencyOpen("open")).toBe(true);
    expect(isDeficiencyOpen("quoted")).toBe(true);
    expect(isDeficiencyOpen("approved")).toBe(true);
    expect(isDeficiencyOpen("scheduled")).toBe(false);
    expect(isDeficiencyOpen("resolved")).toBe(false);
    expect(isDeficiencyOpen("dismissed")).toBe(false);
  });

  it("offers a quote or a booking straight from triage", () => {
    expect(nextDeficiencyStatuses("open")).toEqual(["quoted", "scheduled", "dismissed"]);
  });

  it("lets a declined deficiency be quoted again, because customers change their minds", () => {
    expect(canTransitionDeficiency("declined", "quoted")).toBe(true);
  });

  it("treats resolved and dismissed as the end of the line", () => {
    for (const to of ALL) {
      if (to === "resolved") continue;
      expect(canTransitionDeficiency("resolved", to), `resolved -> ${to}`).toBe(false);
    }
    for (const to of ALL) {
      if (to === "dismissed") continue;
      expect(canTransitionDeficiency("dismissed", to), `dismissed -> ${to}`).toBe(false);
    }
  });

  it("allows a repeat of the current status as a no-op", () => {
    for (const s of ALL) expect(canTransitionDeficiency(s, s), s).toBe(true);
  });

  it("never offers a move it would then refuse", () => {
    for (const from of ALL) {
      for (const to of nextDeficiencyStatuses(from)) {
        expect(canTransitionDeficiency(from, to), `${from} -> ${to}`).toBe(true);
      }
    }
  });
});
