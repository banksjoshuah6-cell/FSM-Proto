import { describe, expect, it } from "vitest";
import { foldBalances, negativeBalances, round, totalForItem, transferPair, valueOf } from "./inventory";

const VAN = "van-1";
const WAREHOUSE = "wh-1";
const COIL = "item-coil";
const SWITCH = "item-switch";

describe("folding movements into balances", () => {
  it("sums movements per place and per item", () => {
    const balances = foldBalances([
      { stockLocationId: WAREHOUSE, priceBookItemId: COIL, quantity: 10 },
      { stockLocationId: WAREHOUSE, priceBookItemId: COIL, quantity: -3 },
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: 3 },
      { stockLocationId: VAN, priceBookItemId: SWITCH, quantity: 2 },
    ]);
    expect(balances).toHaveLength(3);
    expect(balances.find((b) => b.stockLocationId === WAREHOUSE && b.priceBookItemId === COIL)?.quantity).toBe(7);
    expect(balances.find((b) => b.stockLocationId === VAN && b.priceBookItemId === COIL)?.quantity).toBe(3);
  });

  it("gives the same answer whatever order the movements arrive in", () => {
    // The point of a ledger: a technician's consumption can land hours late,
    // after a transfer that logically followed it.
    const moves = [
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: 5 },
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: -1 },
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: -2 },
    ];
    const forwards = foldBalances(moves)[0].quantity;
    const backwards = foldBalances([...moves].reverse())[0].quantity;
    expect(forwards).toBe(2);
    expect(backwards).toBe(2);
  });

  it("does not leave float dust in a balance", () => {
    // 0.1 + 0.2 is the classic; a van holding 0.30000000000000004 reels is a
    // bug report waiting to happen.
    const [balance] = foldBalances([
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: 0.1 },
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: 0.2 },
    ]);
    expect(balance.quantity).toBe(0.3);
  });

  it("is empty for no movements rather than throwing", () => {
    expect(foldBalances([])).toEqual([]);
  });

  it("keeps a balance that has gone to zero, so the row still shows", () => {
    const balances = foldBalances([
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: 1 },
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: -1 },
    ]);
    expect(balances).toHaveLength(1);
    expect(balances[0].quantity).toBe(0);
  });
});

describe("totals and negatives", () => {
  const balances = [
    { stockLocationId: WAREHOUSE, priceBookItemId: COIL, quantity: 7 },
    { stockLocationId: VAN, priceBookItemId: COIL, quantity: -2 },
    { stockLocationId: VAN, priceBookItemId: SWITCH, quantity: 4 },
  ];

  it("adds one item up across every place", () => {
    expect(totalForItem(balances, COIL)).toBe(5);
    expect(totalForItem(balances, SWITCH)).toBe(4);
  });

  it("is zero for an item nobody holds", () => {
    expect(totalForItem(balances, "item-nothing")).toBe(0);
  });

  it("surfaces places holding less than nothing", () => {
    // Not an error: the van's figure was already wrong, and the technician
    // fitting the part is what revealed it.
    expect(negativeBalances(balances)).toEqual([
      { stockLocationId: VAN, priceBookItemId: COIL, quantity: -2 },
    ]);
  });
});

describe("valuing stock", () => {
  it("multiplies quantity by the cost recorded at the time", () => {
    expect(
      valueOf([
        { quantity: 3, unitCostCents: 120_00 },
        { quantity: 2, unitCostCents: 8_50 },
      ]),
    ).toBe(37_700);
  });

  it("counts an item with no known cost as nothing, rather than as NaN", () => {
    expect(valueOf([{ quantity: 5, unitCostCents: null }])).toBe(0);
  });
});

describe("transfers", () => {
  it("makes two movements that sum to zero", () => {
    const pair = transferPair({
      fromStockLocationId: WAREHOUSE,
      toStockLocationId: VAN,
      priceBookItemId: COIL,
      quantity: 4,
    });
    expect(pair).toHaveLength(2);
    expect(pair[0]).toEqual({ stockLocationId: WAREHOUSE, priceBookItemId: COIL, quantity: -4 });
    expect(pair[1]).toEqual({ stockLocationId: VAN, priceBookItemId: COIL, quantity: 4 });
    expect(pair[0].quantity + pair[1].quantity).toBe(0);
  });

  it("treats a negative quantity as the same transfer, not a reversed one", () => {
    // Direction is the two location arguments. Letting a minus sign flip it as
    // well would mean a typo silently moved stock the other way.
    const pair = transferPair({
      fromStockLocationId: WAREHOUSE,
      toStockLocationId: VAN,
      priceBookItemId: COIL,
      quantity: -4,
    });
    expect(pair[0].quantity).toBe(-4);
    expect(pair[1].quantity).toBe(4);
  });

  it("leaves the total across both places unchanged", () => {
    const before = foldBalances([{ stockLocationId: WAREHOUSE, priceBookItemId: COIL, quantity: 10 }]);
    const after = foldBalances([
      { stockLocationId: WAREHOUSE, priceBookItemId: COIL, quantity: 10 },
      ...transferPair({
        fromStockLocationId: WAREHOUSE,
        toStockLocationId: VAN,
        priceBookItemId: COIL,
        quantity: 4,
      }),
    ]);
    expect(totalForItem(before, COIL)).toBe(10);
    expect(totalForItem(after, COIL)).toBe(10);
  });
});

describe("rounding", () => {
  it("keeps four decimal places and drops the noise below", () => {
    expect(round(0.1 + 0.2)).toBe(0.3);
    expect(round(1 / 3)).toBe(0.3333);
    expect(round(2)).toBe(2);
  });
});
