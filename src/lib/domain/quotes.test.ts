import { describe, expect, it } from "vitest";
import type { ProposedPart } from "./deficiency-parts";
import {
  canTransitionQuote,
  composeQuoteEmail,
  formatQuoteNumber,
  isQuoteOpen,
  nextQuoteStatuses,
  quoteLinesFromDeficiency,
  quoteTotals,
} from "./quotes";
import type { QuoteStatus } from "@/db/schema";

const ALL: QuoteStatus[] = ["draft", "sent", "approved", "declined", "cancelled"];

describe("quote numbering", () => {
  it("numbers quotes from QT-1001", () => {
    expect(formatQuoteNumber(1)).toBe("QT-1001");
    expect(formatQuoteNumber(42)).toBe("QT-1042");
  });
});

describe("the quote lifecycle", () => {
  it("only offers moves it will then allow", () => {
    for (const from of ALL) {
      for (const to of nextQuoteStatuses(from)) {
        expect(canTransitionQuote(from, to)).toBe(true);
      }
    }
  });

  it("lets a sent quote go back to draft, because scopes change on the phone", () => {
    expect(canTransitionQuote("sent", "draft")).toBe(true);
  });

  it("will not re-decide a quote the customer has already answered", () => {
    // Once it is approved it is a record of what somebody agreed to. Changing
    // that silently would rewrite the basis of an invoice.
    expect(canTransitionQuote("approved", "declined")).toBe(false);
    expect(canTransitionQuote("approved", "draft")).toBe(false);
    expect(canTransitionQuote("declined", "approved")).toBe(false);
  });

  it("will not send a cancelled quote", () => {
    expect(canTransitionQuote("cancelled", "sent")).toBe(false);
    expect(nextQuoteStatuses("cancelled")).toEqual([]);
  });

  it("treats a status as its own no-op", () => {
    for (const status of ALL) expect(canTransitionQuote(status, status)).toBe(true);
  });

  it("counts draft and sent as still waiting on somebody", () => {
    expect(isQuoteOpen("draft")).toBe(true);
    expect(isQuoteOpen("sent")).toBe(true);
    expect(isQuoteOpen("approved")).toBe(false);
    expect(isQuoteOpen("declined")).toBe(false);
    expect(isQuoteOpen("cancelled")).toBe(false);
  });
});

describe("quote totals", () => {
  it("sums the lines", () => {
    const totals = quoteTotals([
      { quantity: 2, unitPriceCents: 14500 },
      { quantity: 1, unitPriceCents: 32000 },
    ]);
    expect(totals.subtotalCents).toBe(61000);
    expect(totals.lineCount).toBe(2);
  });

  it("rounds each line before adding, so the total matches what is printed", () => {
    // 1.5 x $3.33 shows as $5.00 on its own row; the total has to agree with
    // the rows a customer can add up themselves.
    const totals = quoteTotals([{ quantity: 1.5, unitPriceCents: 333 }]);
    expect(totals.subtotalCents).toBe(500);
  });

  it("is zero for an empty quote rather than NaN", () => {
    expect(quoteTotals([])).toEqual({ subtotalCents: 0, lineCount: 0 });
  });
});

describe("turning a write-up into quote lines", () => {
  const part = (over: Partial<ProposedPart> = {}): ProposedPart => ({
    partNumber: "CC-4471",
    description: "Condenser coil",
    quantity: 1,
    unitCostCents: 120_000,
    ...over,
  });

  it("gives every part its own line, carrying the number that gets ordered", () => {
    const lines = quoteLinesFromDeficiency(
      {
        title: "Coil corroded",
        proposedParts: [part(), part({ partNumber: "CN-22", description: "Contactor", quantity: 2, unitCostCents: 8_500 })],
        estimatedLaborMinutes: null,
        estimateCents: null,
      },
      null,
    );
    expect(lines).toEqual([
      { kind: "part", description: "Condenser coil (CC-4471)", quantity: 1, unitPriceCents: 120_000 },
      { kind: "part", description: "Contactor (CN-22)", quantity: 2, unitPriceCents: 8_500 },
    ]);
  });

  it("leaves the brackets off a part with no number", () => {
    const lines = quoteLinesFromDeficiency(
      { title: "x", proposedParts: [part({ partNumber: "" })], estimatedLaborMinutes: null, estimateCents: null },
      null,
    );
    expect(lines[0].description).toBe("Condenser coil");
  });

  it("adds the hours as their own line, priced at the customer's rate", () => {
    const lines = quoteLinesFromDeficiency(
      { title: "x", proposedParts: [], estimatedLaborMinutes: 180, estimateCents: null },
      9_500,
    );
    expect(lines).toEqual([{ kind: "labor", description: "Labour (estimated)", quantity: 3, unitPriceCents: 9_500 }]);
  });

  it("rounds awkward minutes to a sensible fraction of an hour", () => {
    const [labour] = quoteLinesFromDeficiency(
      { title: "x", proposedParts: [], estimatedLaborMinutes: 100, estimateCents: null },
      10_000,
    );
    expect(labour.quantity).toBe(1.67);
  });

  it("leaves labour at zero when the customer has no rate, for the office to price", () => {
    // Visible on the quote and obviously wrong, rather than silently dropped.
    const [labour] = quoteLinesFromDeficiency(
      { title: "x", proposedParts: [], estimatedLaborMinutes: 60, estimateCents: null },
      null,
    );
    expect(labour.unitPriceCents).toBe(0);
  });

  it("falls back to the single rough cost when there are no parts and no hours", () => {
    // How every write-up looked before parts were listed individually.
    const lines = quoteLinesFromDeficiency(
      { title: "Coil corroded", proposedParts: [], estimatedLaborMinutes: null, estimateCents: 240_000 },
      null,
    );
    expect(lines).toEqual([{ kind: "other", description: "Coil corroded", quantity: 1, unitPriceCents: 240_000 }]);
  });

  it("ignores the rough cost once real parts exist, so nothing is counted twice", () => {
    const lines = quoteLinesFromDeficiency(
      { title: "x", proposedParts: [part()], estimatedLaborMinutes: null, estimateCents: 240_000 },
      null,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].unitPriceCents).toBe(120_000);
  });

  it("produces nothing at all when the technician priced nothing", () => {
    expect(
      quoteLinesFromDeficiency({ title: "x", proposedParts: [], estimatedLaborMinutes: null, estimateCents: null }, 9_500),
    ).toEqual([]);
  });
});

describe("the email the customer actually receives", () => {
  const base = {
    orgName: "Brazely Mechanical",
    number: "QT-1042",
    title: "Replace condenser fan motor",
    summary: "Found the motor drawing high amps during the service call.",
    contactName: "Dana Pike",
    siteName: "Riverside Kitchen",
    validUntil: "30 Mar 2026",
    lines: [
      { description: "Condenser fan motor", quantity: 1, unitPriceCents: 32000 },
      { description: "Labour", quantity: 2, unitPriceCents: 12500 },
    ],
  };

  it("puts the number, the work and the company in the subject", () => {
    const { subject } = composeQuoteEmail(base);
    expect(subject).toBe("QT-1042 - Replace condenser fan motor - Brazely Mechanical");
  });

  it("greets the contact by name and says where the work is", () => {
    const { body } = composeQuoteEmail(base);
    expect(body).toContain("Hello Dana Pike,");
    expect(body).toContain("Here is our quote for Replace condenser fan motor at Riverside Kitchen.");
  });

  it("falls back to a plain greeting when nobody is named", () => {
    const { body } = composeQuoteEmail({ ...base, contactName: "   " });
    expect(body).toContain("Hello,");
    expect(body).not.toContain("Hello ,");
  });

  it("lists every line with its own total, and the total of all of them", () => {
    const { body } = composeQuoteEmail(base);
    expect(body).toContain("- Condenser fan motor: $320.00");
    // Quantity is shown only when it is not one, so a single item does not
    // read as "1 x" in a document somebody is deciding on.
    expect(body).toContain("- 2 x Labour: $250.00");
    expect(body).toContain("Total: $570.00");
  });

  it("says when the quote runs out, and leaves the line out when it doesn't", () => {
    expect(composeQuoteEmail(base).body).toContain("valid until 30 Mar 2026");
    expect(composeQuoteEmail({ ...base, validUntil: null }).body).not.toContain("valid until");
  });

  it("asks for the reply that is the whole approval mechanism", () => {
    // There is no portal and no link: "yes" arriving in the inbox is the
    // signature, so the email has to ask for it in as many words.
    expect(composeQuoteEmail(base).body).toContain("Reply to this email to approve");
  });

  it("still reads as a sentence with no covering note and no lines", () => {
    const { body } = composeQuoteEmail({ ...base, summary: "", lines: [], siteName: "" });
    expect(body).toContain("Here is our quote for Replace condenser fan motor.");
    expect(body).not.toContain("  at ");
    expect(body).toContain("Total: see attached.");
  });

  it("carries no markup, because it is pasted into a mail client", () => {
    const { body } = composeQuoteEmail(base);
    expect(body).not.toMatch(/<[a-z/]/i);
  });
});
