import { describe, expect, it } from "vitest";
import {
  canTransitionInvoice,
  composeInvoiceEmail,
  daysOverdue,
  dueDateFor,
  formatInvoiceNumber,
  invoiceTotalCents,
  isInvoiceOutstanding,
  nextInvoiceStatuses,
} from "./invoices";
import type { InvoiceStatus } from "@/db/schema";

const ALL: InvoiceStatus[] = ["draft", "sent", "paid", "void"];

describe("invoice numbering", () => {
  it("numbers invoices from INV-1001", () => {
    expect(formatInvoiceNumber(1)).toBe("INV-1001");
    expect(formatInvoiceNumber(42)).toBe("INV-1042");
  });
});

describe("terms and due dates", () => {
  it("counts the days from the day it was issued", () => {
    expect(dueDateFor("2026-03-02", "on_receipt")).toBe("2026-03-02");
    expect(dueDateFor("2026-03-02", "net_7")).toBe("2026-03-09");
    expect(dueDateFor("2026-03-02", "net_30")).toBe("2026-04-01");
  });

  it("crosses a month and a leap day without drifting", () => {
    expect(dueDateFor("2026-12-20", "net_30")).toBe("2027-01-19");
    expect(dueDateFor("2028-02-01", "net_30")).toBe("2028-03-02");
  });
});

describe("the invoice lifecycle", () => {
  it("only offers moves it will then allow", () => {
    for (const from of ALL) {
      for (const to of nextInvoiceStatuses(from)) expect(canTransitionInvoice(from, to)).toBe(true);
    }
  });

  it("will not reopen a paid invoice", () => {
    // Money moved. Making that not have happened is not a status change.
    expect(canTransitionInvoice("paid", "sent")).toBe(false);
    expect(canTransitionInvoice("paid", "draft")).toBe(false);
    expect(canTransitionInvoice("paid", "void")).toBe(false);
    expect(nextInvoiceStatuses("paid")).toEqual([]);
  });

  it("will not resurrect a voided invoice", () => {
    expect(nextInvoiceStatuses("void")).toEqual([]);
  });

  it("lets a sent invoice be pulled back or withdrawn", () => {
    expect(canTransitionInvoice("sent", "draft")).toBe(true);
    expect(canTransitionInvoice("sent", "void")).toBe(true);
  });

  it("will not mark a draft paid without sending it", () => {
    expect(canTransitionInvoice("draft", "paid")).toBe(false);
  });

  it("counts only a sent invoice as money owed", () => {
    expect(isInvoiceOutstanding("sent")).toBe(true);
    expect(isInvoiceOutstanding("draft")).toBe(false);
    expect(isInvoiceOutstanding("paid")).toBe(false);
    expect(isInvoiceOutstanding("void")).toBe(false);
  });
});

describe("overdue", () => {
  it("counts the days past the due date", () => {
    expect(daysOverdue({ status: "sent", dueOn: "2026-03-01" }, "2026-03-11")).toBe(10);
  });

  it("is not overdue on the day it is due", () => {
    expect(daysOverdue({ status: "sent", dueOn: "2026-03-01" }, "2026-03-01")).toBe(0);
  });

  it("is never overdue when it has been paid, however long it took", () => {
    expect(daysOverdue({ status: "paid", dueOn: "2026-01-01" }, "2026-06-01")).toBe(0);
  });

  it("is never overdue while it is still a draft — nobody has been asked yet", () => {
    expect(daysOverdue({ status: "draft", dueOn: "2026-01-01" }, "2026-06-01")).toBe(0);
  });

  it("is not overdue with no due date", () => {
    expect(daysOverdue({ status: "sent", dueOn: null }, "2026-06-01")).toBe(0);
  });
});

describe("totals", () => {
  const jobs = [
    {
      heading: "WO-1001 — Cooler down",
      lines: [
        { description: "Compressor", quantity: 1, unitPriceCents: 120_000 },
        { description: "Labour", quantity: 2.5, unitPriceCents: 9_500 },
      ],
    },
    { heading: "WO-1002 — Fryer", lines: [{ description: "Thermostat", quantity: 2, unitPriceCents: 9_000 }] },
  ];

  it("adds every line on every job", () => {
    expect(invoiceTotalCents(jobs)).toBe(120_000 + 23_750 + 18_000);
  });

  it("is zero for an invoice with no jobs", () => {
    expect(invoiceTotalCents([])).toBe(0);
  });

  it("is zero for a job that was charged nothing", () => {
    expect(invoiceTotalCents([{ heading: "WO-1003 — Warranty", lines: [] }])).toBe(0);
  });
});

describe("the email the customer actually receives", () => {
  const base = {
    orgName: "Brazely Mechanical",
    number: "INV-1042",
    customerName: "Riverside Restaurant Group",
    issuedOn: "2 Mar 2026",
    dueOn: "1 Apr 2026",
    terms: "net_30" as const,
    notes: "",
    jobs: [
      {
        heading: "WO-1001 — Walk-in cooler not holding",
        lines: [
          { description: "Condenser fan motor", quantity: 1, unitPriceCents: 32_000 },
          { description: "Labour", quantity: 2, unitPriceCents: 12_500 },
        ],
      },
      { heading: "WO-1002 — Fryer thermostat", lines: [{ description: "Thermostat", quantity: 1, unitPriceCents: 14_000 }] },
    ],
  };

  it("puts the number, the company and the amount in the subject", () => {
    expect(composeInvoiceEmail(base).subject).toBe("Invoice INV-1042 - Brazely Mechanical - $710.00");
  });

  it("groups the lines under the job they were done on", () => {
    // Thirty-one lines in a row is unreadable; the question a customer is
    // actually asking is what a charge was for.
    const { body } = composeInvoiceEmail(base);
    const coolerAt = body.indexOf("WO-1001 — Walk-in cooler not holding");
    const motorAt = body.indexOf("Condenser fan motor");
    const fryerAt = body.indexOf("WO-1002 — Fryer thermostat");
    expect(coolerAt).toBeGreaterThan(-1);
    expect(motorAt).toBeGreaterThan(coolerAt);
    expect(fryerAt).toBeGreaterThan(motorAt);
  });

  it("states money to the cent, because this is what they are asked to pay", () => {
    const { body } = composeInvoiceEmail(base);
    expect(body).toContain("- Condenser fan motor: $320.00");
    expect(body).toContain("- 2 x Labour: $250.00");
    expect(body).toContain("Total due: $710.00");
  });

  it("gives the terms and the date payment is due", () => {
    expect(composeInvoiceEmail(base).body).toContain("Net 30 — payment is due by 1 Apr 2026.");
  });

  it("says due on receipt without quoting a date at it", () => {
    const { body } = composeInvoiceEmail({ ...base, terms: "on_receipt" });
    expect(body).toContain("Payment is due on receipt.");
    expect(body).not.toContain("due by");
  });

  it("includes a note when there is one, and no blank gap when there is not", () => {
    expect(composeInvoiceEmail({ ...base, notes: "PO 4471 as agreed." }).body).toContain("PO 4471 as agreed.");
    expect(composeInvoiceEmail(base).body).not.toContain("\n\n\n");
  });

  it("carries no markup, because it is pasted into a mail client", () => {
    expect(composeInvoiceEmail(base).body).not.toMatch(/<[a-z/]/i);
  });
});
