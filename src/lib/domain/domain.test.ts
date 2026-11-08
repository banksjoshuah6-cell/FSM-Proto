import { describe, expect, it } from "vitest";
import { normalizeCategory } from "./categories";
import { addDays, daysBetween, normalizeDate } from "./dates";
import { assessHealth, warrantyStatus } from "./health";
import { formatMoney, parseMoneyToCents } from "./money";
import { matchPriceBook, type PriceBookEntry } from "./pricebook";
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
  // What the score is for: telling a customer their unit is not worth
  // repairing again. Every input is now our own — what we billed them, and
  // what we know about the unit — rather than a vendor's paperwork.
  const base = {
    category: "HVAC",
    usefulLifeYears: null,
    replacementLowCents: 1_450_000,
    warrantyTerms: [{ expiresOn: "2030-01-01" }],
    repairSpendCents: 0,
  };

  it("scores a young, covered unit as healthy", () => {
    const h = assessHealth({ ...base, installDate: "2024-01-01" }, "2026-09-12");
    expect(h.score).toBe(100);
    expect(h.label).toBe("Healthy");
    expect(h.reasons).toEqual([]);
  });

  it("stacks penalties for an old unit out of warranty", () => {
    const h = assessHealth(
      {
        ...base,
        category: "Refrigeration",
        installDate: "2012-01-01",
        warrantyTerms: [{ expiresOn: "2017-01-01" }],
      },
      "2026-09-12",
    );
    // 30 for the expired warranty, 40 for being past its useful life.
    expect(h.score).toBe(30);
    expect(h.label).toBe("Replacement candidate");
    expect(h.reasons).toEqual(["Warranty expired", "Past typical useful life"]);
  });

  it("counts what we have billed against what a replacement costs", () => {
    const h = assessHealth(
      { ...base, installDate: "2024-01-01", replacementLowCents: 100_000, repairSpendCents: 40_000 },
      "2026-09-12",
    );
    expect(h.score).toBe(75);
    expect(h.reasons).toEqual(["$400 of repairs against a $1,000 replacement"]);
  });

  it("leaves a unit alone when the repairs are small against replacing it", () => {
    const h = assessHealth(
      { ...base, installDate: "2024-01-01", replacementLowCents: 100_000, repairSpendCents: 30_000 },
      "2026-09-12",
    );
    expect(h.reasons).toEqual([]);
  });

  it("cannot judge repair spend without a replacement cost on file", () => {
    const h = assessHealth(
      { ...base, installDate: "2024-01-01", replacementLowCents: null, repairSpendCents: 5_000_000 },
      "2026-09-12",
    );
    expect(h.reasons).toEqual([]);
  });

  it("reports warranty status from the latest-expiring term", () => {
    expect(warrantyStatus([], "2026-09-12").label).toBe("None on file");
    expect(warrantyStatus([{ expiresOn: "2026-10-01" }], "2026-09-12").label).toBe("Expiring soon");
    expect(warrantyStatus([{ expiresOn: "2025-10-01" }], "2026-09-12").label).toBe("Expired");
    expect(warrantyStatus([{ expiresOn: "2025-10-01" }, { expiresOn: "2028-01-01" }], "2026-09-12").label).toBe("Covered");
  });
});

describe("price book matching", () => {
  // How a part a technician typed on a phone finds its price.
  const entries: PriceBookEntry[] = [
    { id: "motor-any", name: "Blower motor", kind: "part", category: null, unit: "each", lowCents: 90_000, highCents: 140_000, keywords: "" },
    { id: "motor-hvac", name: "Blower motor", kind: "part", category: "HVAC", unit: "each", lowCents: 100_000, highCents: 130_000, keywords: "fan motor" },
    { id: "labor", name: "Refrigeration labor", kind: "labor", category: null, unit: "hour", lowCents: 11_000, highCents: 16_000, keywords: "refrigeration labour" },
    { id: "motor-job", name: "Blower motor replacement", kind: "labor", category: "HVAC", unit: "job", lowCents: 56_000, highCents: 80_000, keywords: "blower motor" },
  ];

  it("prices a bare labour line from the job it belongs to", () => {
    const hit = matchPriceBook({ description: "Labor — 3.5 hrs", kind: "labor" }, "HVAC", entries, "Blower motor and capacitor replacement");
    expect(hit?.id).toBe("motor-job");
  });

  it("only falls back to the work description for labour lines", () => {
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

