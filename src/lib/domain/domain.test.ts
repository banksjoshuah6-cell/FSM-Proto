import { describe, expect, it } from "vitest";
import { auditQuote, lineStatus } from "./benchmark";
import { buildCapitalPlan, planDeferral, type CapitalAsset } from "./capital";
import { normalizeCategory } from "./categories";
import { addDays, daysBetween, normalizeDate } from "./dates";
import { assessHealth, currentValueCents, warrantyStatus } from "./health";
import { formatMoney, parseMoneyToCents } from "./money";
import { benchmarkFromEntry, matchPriceBook, type PriceBookEntry } from "./pricebook";
import { coveringTerms, suggestTermDefaults } from "./warranty";

describe("money", () => {
  it("parses common spreadsheet formats into cents", () => {
    expect(parseMoneyToCents("$1,234.50")).toBe(123450);
    expect(parseMoneyToCents("1234.5")).toBe(123450);
    expect(parseMoneyToCents("(250)")).toBe(-25000);
    expect(parseMoneyToCents(99.99)).toBe(9999);
    expect(parseMoneyToCents("")).toBeNull();
    expect(parseMoneyToCents("abc")).toBeNull();
  });
  it("formats cents", () => {
    expect(formatMoney(320000)).toBe("$3,200");
    expect(formatMoney(12345, { exact: true })).toBe("$123.45");
    expect(formatMoney(null)).toBe("—");
  });
});

describe("dates", () => {
  it("normalizes spreadsheet date formats", () => {
    expect(normalizeDate("2026-03-14")).toBe("2026-03-14");
    expect(normalizeDate("3/14/2026")).toBe("2026-03-14");
    expect(normalizeDate("3/14/26")).toBe("2026-03-14");
    expect(normalizeDate("2026/3/4")).toBe("2026-03-04");
    expect(normalizeDate(46095)).toBe("2026-03-14"); // Excel serial
    expect(normalizeDate("2/30/2026")).toBeNull();
    expect(normalizeDate("soon")).toBeNull();
  });
  it("does day math on calendar dates", () => {
    expect(daysBetween("2026-01-01", "2026-03-01")).toBe(59);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("categories", () => {
  it("maps free text to known categories", () => {
    expect(normalizeCategory("hvac")).toBe("HVAC");
    expect(normalizeCategory("Walk-in Cooler")).toBe("Refrigeration");
    expect(normalizeCategory("Dish machine")).toBe("Warewash");
    expect(normalizeCategory("Espresso")).toBe("Other");
  });
});

describe("health", () => {
  const base = {
    category: "HVAC",
    usefulLifeYears: null,
    replacementLowCents: 1_450_000,
    warrantyTerms: [{ expiresOn: "2030-01-01" }],
    records: [],
  };

  it("scores a young, covered asset as healthy", () => {
    const h = assessHealth({ ...base, installDate: "2024-01-01" }, "2026-09-12");
    expect(h.score).toBe(100);
    expect(h.label).toBe("Healthy");
  });

  it("stacks penalties for an old, out-of-warranty asset with an open quote", () => {
    const h = assessHealth(
      {
        ...base,
        category: "Refrigeration",
        installDate: "2012-01-01",
        warrantyTerms: [{ expiresOn: "2017-01-01" }],
        records: [{ kind: "quote", status: "pending", totalCents: 410000 }],
      },
      "2026-09-12",
    );
    expect(h.score).toBe(10); // 30 expired + 40 past life + 20 open quote
    expect(h.label).toBe("Replacement candidate");
    expect(h.reasons).toContain("Open quote of $4,100");
  });

  it("counts invoices, not quotes, as repair spend", () => {
    const h = assessHealth(
      {
        ...base,
        installDate: "2024-01-01",
        replacementLowCents: 100_000,
        records: [
          { kind: "invoice", status: "paid", totalCents: 40_000 },
          { kind: "quote", status: "approved", totalCents: 90_000 },
        ],
      },
      "2026-09-12",
    );
    expect(h.reasons).toEqual(["Repair spend over 35% of replacement cost"]);
  });

  it("reports warranty status from the latest-expiring term", () => {
    expect(warrantyStatus([], "2026-09-12").label).toBe("None on file");
    expect(warrantyStatus([{ expiresOn: "2026-10-01" }], "2026-09-12").label).toBe("Expiring soon");
    expect(warrantyStatus([{ expiresOn: "2020-01-01" }, { expiresOn: "2031-01-01" }], "2026-09-12").label).toBe("Covered");
  });

  it("depreciates to a 10% salvage floor", () => {
    const a = { purchaseCostCents: 1_000_000, category: "Ice Machine", usefulLifeYears: null };
    expect(currentValueCents({ ...a, installDate: "2000-01-01" }, "2026-09-12")).toBe(100_000);
    expect(currentValueCents({ ...a, installDate: null }, "2026-09-12")).toBe(1_000_000);
  });
});

describe("quote audit", () => {
  // The blower-motor quote from the demo: $3,200 against a $1,790–$2,470 fair range.
  const lines = [
    { amountCents: 145_000, benchLowCents: 100_000, benchHighCents: 130_000 },
    { amountCents: 18_000, benchLowCents: 8_000, benchHighCents: 12_000 },
    { amountCents: 120_000, benchLowCents: 56_000, benchHighCents: 80_000 },
    { amountCents: 37_000, benchLowCents: 15_000, benchHighCents: 25_000 },
  ];

  it("flags a quote above its fair-price ceiling", () => {
    const a = auditQuote(lines, 320_000);
    expect(a.benchLowCents).toBe(179_000);
    expect(a.benchHighCents).toBe(247_000);
    expect(a.overCents).toBe(73_000);
    expect(a.overPct).toBe(30);
    expect(a.flaggedLines).toBe(4);
    expect(a.fullyBenchmarked).toBe(true);
  });

  it("stops flagging once negotiated into range", () => {
    expect(auditQuote(lines, 240_000).overCents).toBe(0);
  });

  it("leaves unbenchmarked lines out of the comparison", () => {
    const a = auditQuote([...lines, { amountCents: 50_000, benchLowCents: null, benchHighCents: null }], 370_000);
    expect(a.unbenchmarkedCents).toBe(50_000);
    expect(a.overCents).toBe(73_000);
    expect(a.fullyBenchmarked).toBe(false);
  });

  it("classifies individual lines", () => {
    expect(lineStatus({ amountCents: 5, benchLowCents: 10, benchHighCents: 20 }).status).toBe("under");
    expect(lineStatus({ amountCents: 15, benchLowCents: 10, benchHighCents: 20 }).status).toBe("in_range");
    expect(lineStatus({ amountCents: 15, benchLowCents: null, benchHighCents: null }).status).toBe("no_benchmark");
  });
});

describe("price book", () => {
  const entries: PriceBookEntry[] = [
    { id: "motor-any", name: "Blower motor", kind: "part", category: null, unit: "each", lowCents: 90_000, highCents: 140_000, keywords: "" },
    { id: "motor-hvac", name: "Blower motor", kind: "part", category: "HVAC", unit: "each", lowCents: 100_000, highCents: 130_000, keywords: "fan motor" },
    { id: "labor", name: "Refrigeration labor", kind: "labor", category: null, unit: "hour", lowCents: 11_000, highCents: 16_000, keywords: "refrigeration labour" },
    { id: "motor-job", name: "Blower motor replacement", kind: "labor", category: "HVAC", unit: "job", lowCents: 56_000, highCents: 80_000, keywords: "blower motor" },
  ];

  it("prices a bare labor line from the job it belongs to", () => {
    const hit = matchPriceBook({ description: "Labor — 3.5 hrs", kind: "labor" }, "HVAC", entries, "Blower motor and capacitor replacement");
    expect(hit?.id).toBe("motor-job");
    // A per-job range stays flat no matter how many hours were billed.
    expect(benchmarkFromEntry(hit!, 3.5)).toEqual({ benchLowCents: 56_000, benchHighCents: 80_000 });
  });

  it("only falls back to the work description for labor lines", () => {
    expect(matchPriceBook({ description: "Misc parts", kind: "part" }, "HVAC", entries, "Blower motor replacement")).toBeNull();
  });

  it("prefers the category-specific entry", () => {
    expect(matchPriceBook({ description: "Blower motor (OEM)", kind: "part" }, "HVAC", entries)?.id).toBe("motor-hvac");
    expect(matchPriceBook({ description: "Blower motor (OEM)", kind: "part" }, "Cooking", entries)?.id).toBe("motor-any");
  });

  it("requires the same kind of line and a phrase match", () => {
    expect(matchPriceBook({ description: "Blower motor install", kind: "travel" }, "HVAC", entries)).toBeNull();
    expect(matchPriceBook({ description: "Capacitor", kind: "part" }, "HVAC", entries)).toBeNull();
  });

  it("scales per-unit ranges by quantity", () => {
    expect(benchmarkFromEntry(entries[2], 3.5)).toEqual({ benchLowCents: 38_500, benchHighCents: 56_000 });
  });
});

describe("warranty coverage", () => {
  const terms = [
    { component: "Parts & Labor", coversAll: true, keywords: "", startsOn: null, expiresOn: "2019-06-01" },
    { component: "Compressor", coversAll: false, keywords: "", startsOn: null, expiresOn: "2028-06-01" },
    { component: "Heat Exchanger", coversAll: false, keywords: "heat exchanger", startsOn: null, expiresOn: "2033-06-01" },
  ];

  it("does not match unrelated work to an active component warranty", () => {
    expect(coveringTerms(terms, "2026-08-21", "Blower motor and capacitor replacement")).toEqual([]);
  });

  it("matches work that names a covered component", () => {
    expect(coveringTerms(terms, "2026-07-29", "Compressor failure — full replacement").map((t) => t.component)).toEqual([
      "Compressor",
    ]);
  });

  it("applies full coverage to any work while it is active", () => {
    expect(coveringTerms(terms, "2019-01-10", "Door gasket").map((t) => t.component)).toEqual(["Parts & Labor"]);
  });

  it("suggests defaults from the component name", () => {
    expect(suggestTermDefaults("Parts & Labor")).toEqual({ coversAll: true, keywords: "" });
    expect(suggestTermDefaults("Compressor")).toEqual({ coversAll: false, keywords: "compressor" });
  });
});

describe("capital planning", () => {
  const asset = (over: Partial<CapitalAsset>): CapitalAsset => ({
    id: "x",
    name: "Asset",
    locationName: null,
    category: "HVAC",
    installDate: "2020-01-01",
    usefulLifeYears: null,
    replacementLowCents: 1_000_000,
    replacementHighCents: 1_200_000,
    healthScore: 80,
    ...over,
  });

  it("buckets by health and projects replacement years", () => {
    const plan = buildCapitalPlan(
      [
        asset({ id: "a", healthScore: 20, installDate: "2005-01-01" }),
        asset({ id: "b", healthScore: 55 }),
        asset({ id: "c", healthScore: 90, replacementHighCents: null }),
        asset({ id: "d", healthScore: 95, installDate: null, replacementLowCents: null, replacementHighCents: null }),
      ],
      "2026-09-12",
    );
    expect(plan.counts).toEqual({ critical: 1, recommended: 1, deferrable: 2 });
    expect(plan.totals.critical).toBe(1_100_000);
    expect(plan.totals.deferrable).toBe(1_000_000);
    expect(plan.missingEstimates).toBe(1);
    expect(plan.items.find((i) => i.id === "a")).toMatchObject({ projectedYear: 2026, overdue: true });
    expect(plan.roadmap.map((r) => r.year)).toEqual([2026, 2035]);
    expect(plan.unknownYear.map((i) => i.id)).toEqual(["d"]);
  });

  it("defers the healthiest assets first until the target is met", () => {
    const plan = buildCapitalPlan(
      [
        asset({ id: "p", healthScore: 75, replacementLowCents: 500_000, replacementHighCents: 500_000 }),
        asset({ id: "q", healthScore: 95, replacementLowCents: 300_000, replacementHighCents: 300_000 }),
        asset({ id: "r", healthScore: 30 }),
      ],
      "2026-09-12",
    );
    const d = planDeferral(plan.items, 600_000);
    expect(d.chosen.map((i) => i.id)).toEqual(["q", "p"]);
    expect(d.freedCents).toBe(800_000);
    expect(d.shortfallCents).toBe(0);
    expect(planDeferral(plan.items, 2_000_000).shortfallCents).toBe(1_200_000);
  });
});
