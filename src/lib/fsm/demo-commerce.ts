import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "../../db";
import { addDays } from "../domain/dates";
import type { ProposedPart } from "../domain/deficiency-parts";
import { formatInvoiceNumber, dueDateFor } from "../domain/invoices";
import { formatQuoteNumber, quoteLinesFromDeficiency } from "../domain/quotes";
import { refreshSalesOrder } from "./billing";
import type { PriceBookItem, SeededWork } from "./demo-data";

/**
 * The paperwork side of the sample company: stock, write-ups, quotes, sales
 * orders and invoices.
 *
 * This exists because of what a fresh workspace used to look like. Dispatch and
 * the work orders were full and convincing, and then Deficiencies, Quotes,
 * Sales orders, Invoices and Inventory — five of the eleven things in the nav —
 * all opened empty. Three of those are most of what the product is for, so the
 * demo quietly argued the opposite of its own case.
 *
 * Nothing here is typed straight onto the document it appears on. The sales
 * orders are built by refreshSalesOrder, the same function the sync route calls
 * when a technician finishes a visit, from the parts and hours the field data
 * put on those jobs. The stock consumption comes off the van of the technician
 * who fitted the part, pointing at the part row that caused it. So every figure
 * can be followed back to something, which is the thing a prospect clicks on.
 */

/** Dollars to cents, the same shorthand the portfolio seeder uses. */
const dollars = (n: number) => Math.round(n * 100);

interface Input {
  locationIds: string[];
  /** The sample equipment, keyed by its ref, so a write-up can name its machine. */
  assets: Map<string, string>;
  priceBook: PriceBookItem[];
  work: SeededWork;
}

/**
 * The write-ups. Three were found on a job and one off the back of a passing
 * look, which is the case worth having in the data: a technician noticing
 * something while on site for an unrelated call.
 */
interface DemoDeficiency {
  ref: string;
  /** The finished job it was found on, by its ref, or null for one found off-job. */
  job: string | null;
  /** Fallback placement when there is no job: by location index and asset ref. */
  site?: number;
  asset?: string;
  title: string;
  detail: string;
  severity: "safety" | "failing" | "worn" | "advisory";
  status: "open" | "quoted" | "approved";
  daysAgo: number;
  parts?: ProposedPart[];
  /** Hours the technician reckoned, which becomes the quote's labour line. */
  laborMinutes?: number;
  /** Only used when there are neither parts nor hours. */
  estimate?: number;
}

const DEFICIENCIES: DemoDeficiency[] = [
  {
    ref: "coils",
    job: "paid",
    title: "Condenser coils fouled and fan blade cracked",
    detail:
      "Coils are packed solid with grease from the hood discharge above them. One fan blade has a hairline crack at the hub. It will run like this but it is costing them head pressure, and the blade will let go.",
    severity: "worn",
    // Raising a quote from a write-up moves it to quoted, and there is a draft
    // quote against this one below.
    status: "quoted",
    daysAgo: 38,
    parts: [
      { partNumber: "KP-FAN-16", description: "Condenser fan blade, 16in", quantity: 1, unitCostCents: dollars(148) },
      { partNumber: "CHEM-CC-1G", description: "Coil cleaner, 1 gal", quantity: 2, unitCostCents: dollars(34) },
    ],
    laborMinutes: 150,
  },
  {
    ref: "exchanger",
    job: "overdue",
    title: "Heat exchanger showing stress cracks",
    detail:
      "Two cracks visible on the second cell with a mirror. Combustion reads high on CO. This is the one to deal with before heating season, and I would not leave it past that.",
    severity: "safety",
    status: "quoted",
    daysAgo: 44,
    parts: [
      { partNumber: "TRN-HX-YSC120", description: "Heat exchanger cell, YSC120", quantity: 1, unitCostCents: dollars(2240) },
      { partNumber: "TRN-GSK-04", description: "Flue gasket set", quantity: 1, unitCostCents: dollars(62) },
    ],
    laborMinutes: 420,
  },
  {
    ref: "booster",
    job: "sent",
    // Found while on site for the ice machine, so the job's machine is not the
    // one it is about. This is the ordinary case, not an edge one.
    asset: "AST-1005",
    title: "Dish machine rinse booster element weak",
    detail:
      "Final rinse reaching 171F, which passes but only just, and it is taking three minutes to recover between racks. Element is scaled. Health inspection is due in the spring.",
    severity: "failing",
    status: "approved",
    daysAgo: 9,
    parts: [
      { partNumber: "HB-ELM-240", description: "Booster element, 240V", quantity: 1, unitCostCents: dollars(386) },
    ],
    laborMinutes: 180,
  },
  {
    // Nothing has been quoted against this one yet, so the Quote this button
    // on it has somewhere to go.
    ref: "valves",
    job: null,
    site: 1,
    asset: "AST-1003",
    title: "Two burner valves seized on the range",
    detail:
      "Front left and centre valves will not turn past half. The kitchen is working around them. Both valves and the pilot assembly want doing at the same time while the top is off.",
    severity: "failing",
    status: "open",
    daysAgo: 6,
    parts: [
      { partNumber: "VUL-VLV-36", description: "Burner valve, V6B36S", quantity: 2, unitCostCents: dollars(96) },
      { partNumber: "VUL-PIL-02", description: "Pilot assembly", quantity: 1, unitCostCents: dollars(54) },
    ],
    laborMinutes: 90,
  },
  {
    ref: "gaskets",
    job: null,
    site: 3,
    asset: "AST-1006",
    title: "Freezer door gaskets perished all round",
    detail:
      "Spotted on a walk round while I was on site for something else. All four gaskets are hard and split at the corners, icing up the frame. Not urgent, but it is running longer than it needs to.",
    severity: "advisory",
    status: "open",
    daysAgo: 4,
    estimate: 680,
  },
];

export async function seedCommerceData(
  tx: Db,
  orgId: string,
  userId: string,
  input: Input,
  today: string,
): Promise<void> {
  const { priceBook, work } = input;
  const byName = new Map(priceBook.map((item) => [item.name, item]));
  const byId = new Map(priceBook.map((item) => [item.id, item]));

  /** Noon on a day counted back from today, so a movement sorts where it belongs. */
  const on = (daysAgo: number, hour = 12) => new Date(`${addDays(today, -daysAgo)}T${String(hour).padStart(2, "0")}:00:00`);

  // ---------------------------------------------------------------- inventory

  const [warehouse] = await tx
    .insert(schema.stockLocations)
    .values({
      organizationId: orgId,
      kind: "warehouse",
      name: "Main warehouse",
      // No location, deliberately. A warehouse can borrow an address from the
      // in-house estate, but adding the yard to `locations` to give it one put
      // a customer-less site in front of everything that lists them: the
      // job-site picker, the in-house list on a customer page. The address
      // goes in the notes instead, where it is read and nothing else.
      locationId: null,
      notes: "2140 Shop Road, Austin TX. Shelves A to F, counted on the first of the month.",
    })
    .returning({ id: schema.stockLocations.id });

  const vanFor = [
    { name: "Van 12 – J. Rivera", technician: "J. Rivera", notes: "Refrigeration and HVAC. Lift gate." },
    { name: "Van 7 – S. Nguyen", technician: "S. Nguyen", notes: "Refrigeration." },
  ];
  /** Which van belongs to which technician, which is what makes draw-down possible. */
  const vanByTechnician = new Map<string, string>();
  for (const v of vanFor) {
    const technicianId = work.technicianIds.get(v.technician) ?? null;
    const [van] = await tx
      .insert(schema.stockLocations)
      .values({
        organizationId: orgId,
        kind: "van",
        name: v.name,
        technicianId,
        notes: v.notes,
      })
      .returning({ id: schema.stockLocations.id });
    if (technicianId) vanByTechnician.set(technicianId, van.id);
  }
  const vans = [...vanByTechnician.values()];

  async function move(
    stockLocationId: string,
    itemName: string,
    quantity: number,
    reason: "receipt" | "transfer" | "consumption" | "correction" | "adjustment",
    daysAgo: number,
    note: string,
    extra: { transferGroupId?: string; visitPartId?: string } = {},
  ): Promise<void> {
    const item = byName.get(itemName);
    if (!item) return;
    await tx.insert(schema.stockMovements).values({
      organizationId: orgId,
      stockLocationId,
      priceBookItemId: item.id,
      quantity,
      reason,
      unitCostCents: item.unitCostCents,
      note,
      transferGroupId: extra.transferGroupId ?? null,
      visitPartId: extra.visitPartId ?? null,
      createdByUserId: userId,
      createdAt: on(daysAgo),
    });
  }

  /** Both halves of one transfer, sharing a group id so they read as one act. */
  async function transfer(toVan: string, itemName: string, quantity: number, daysAgo: number, note: string): Promise<void> {
    const group = crypto.randomUUID();
    await move(warehouse.id, itemName, -quantity, "transfer", daysAgo, note, { transferGroupId: group });
    await move(toVan, itemName, quantity, "transfer", daysAgo, note, { transferGroupId: group });
  }

  // The opening count, far enough back that the vans were already stocked when
  // the finished jobs below drew parts off them. A demo that opens on a
  // negative balance reads as a bug rather than as history.
  for (const [itemName, quantity] of [
    ["Capacitor", 30],
    ["Igniter assembly", 12],
    ["Blower motor", 4],
    ["Compressor", 3],
    ["Evaporator plate", 3],
    ["Burner assembly", 8],
  ] as const) {
    await move(warehouse.id, itemName, quantity, "receipt", 60, "Opening count");
  }

  if (vans.length === 2) {
    await transfer(vans[0], "Capacitor", 6, 55, "Van restock");
    await transfer(vans[0], "Igniter assembly", 3, 55, "Van restock");
    await transfer(vans[0], "Compressor", 1, 55, "Carrying one for the Riverside cooler");
    await transfer(vans[1], "Capacitor", 4, 50, "Van restock");
    await transfer(vans[1], "Evaporator plate", 1, 50, "Van restock");
  }

  await move(warehouse.id, "Capacitor", 12, "receipt", 12, "PO 4471 received");
  await move(warehouse.id, "Igniter assembly", 6, "receipt", 12, "PO 4471 received");
  if (vans.length === 2) {
    await transfer(vans[0], "Capacitor", 4, 6, "Van restock");
    await move(vans[1], "Capacitor", -1, "correction", 3, "Shelf count: one short of the ledger.");
  }

  // What the finished jobs took off the vans.
  //
  // Driven by the part rows the field data wrote and pointing back at them,
  // which is exactly what the sync route's draw-down does when a technician
  // logs a part. So the ledger agrees with the work instead of being a separate
  // story about it, and the movement is dated the day the part went in rather
  // than the day the sample data was loaded.
  //
  // A technician with no van has nothing to draw down, which is why two of the
  // four finished jobs leave the stock alone. That is the real case: not
  // everybody on the roster carries stock.
  for (const job of work.jobs.values()) {
    const van = job.technicianId ? vanByTechnician.get(job.technicianId) : undefined;
    if (!van || job.visitIds.length === 0) continue;

    const [workOrder] = await tx
      .select({ number: schema.workOrders.number })
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, orgId), eq(schema.workOrders.id, job.workOrderId)))
      .limit(1);

    const fitted = await tx
      .select({
        id: schema.visitParts.id,
        priceBookItemId: schema.visitParts.priceBookItemId,
        quantity: schema.visitParts.quantity,
        completedAt: schema.visits.completedAt,
      })
      .from(schema.visitParts)
      .innerJoin(schema.visits, eq(schema.visits.id, schema.visitParts.visitId))
      .where(and(eq(schema.visitParts.organizationId, orgId), inArray(schema.visitParts.visitId, job.visitIds)));

    for (const part of fitted) {
      const item = part.priceBookItemId ? byId.get(part.priceBookItemId) : undefined;
      // Buy-to-order parts never had a balance to come off.
      if (!item || !item.stockTracked) continue;
      await tx.insert(schema.stockMovements).values({
        organizationId: orgId,
        stockLocationId: van,
        priceBookItemId: item.id,
        quantity: -part.quantity,
        reason: "consumption",
        unitCostCents: item.unitCostCents,
        note: `Fitted on ${workOrder?.number ?? "a job"}`,
        visitPartId: part.id,
        createdByUserId: userId,
        createdAt: part.completedAt ?? on(1),
      });
    }
  }

  // ------------------------------------------------------------- write-ups

  const deficiencyIds = new Map<string, string>();
  for (const d of DEFICIENCIES) {
    const job = d.job ? work.jobs.get(d.job) : undefined;
    const locationId = job?.locationId ?? (d.site === undefined ? null : (input.locationIds[d.site] ?? null));

    // Its own machine wins over the job's. A write-up made while on site for
    // something else is about a different machine, and inheriting the job's
    // would file it against the wrong service history.
    const assetId = (d.asset ? (input.assets.get(d.asset) ?? null) : null) ?? job?.assetId ?? null;

    // Who it would be billed to, which the job knows and an off-job write-up
    // has to look up. Without it a quote raised from this has no labour rate.
    let customerId = job?.customerId ?? null;
    if (!customerId && locationId) {
      const [site] = await tx
        .select({ customerId: schema.locations.customerId })
        .from(schema.locations)
        .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.id, locationId)))
        .limit(1);
      customerId = site?.customerId ?? null;
    }

    const [row] = await tx
      .insert(schema.deficiencies)
      .values({
        organizationId: orgId,
        visitId: job?.visitIds[0] ?? null,
        workOrderId: job?.workOrderId ?? null,
        assetId,
        locationId,
        customerId,
        title: d.title,
        detail: d.detail,
        severity: d.severity,
        status: d.status,
        estimateCents: d.estimate === undefined ? null : dollars(d.estimate),
        proposedParts: d.parts ?? [],
        estimatedLaborMinutes: d.laborMinutes ?? null,
        reportedByUserId: userId,
        reportedAt: on(d.daysAgo, 15),
        clientId: crypto.randomUUID(),
        createdAt: on(d.daysAgo, 15),
      })
      .returning({ id: schema.deficiencies.id });
    deficiencyIds.set(d.ref, row.id);
  }

  // ---------------------------------------------------------------- quotes

  /** What this customer's labour is worth, which is the office's call, not the technician's. */
  async function laborRateFor(customerId: string | null): Promise<number | null> {
    if (!customerId) return null;
    const [row] = await tx
      .select({ rate: schema.customers.defaultLaborRateCents })
      .from(schema.customers)
      .where(and(eq(schema.customers.organizationId, orgId), eq(schema.customers.id, customerId)))
      .limit(1);
    return row?.rate ?? null;
  }

  interface DemoQuote {
    deficiency: string;
    title: string;
    summary: string;
    status: "draft" | "sent" | "approved";
    daysAgo: number;
    decidedByName?: string;
    decisionNote?: string;
  }

  const QUOTES: DemoQuote[] = [
    {
      deficiency: "coils",
      title: "Condenser clean and fan blade — walk-in cooler",
      summary:
        "Following the compressor replacement in the walk-in, the condenser needs cleaning down and one fan blade is cracked. Doing both will bring the head pressure back and stop the next failure.",
      status: "draft",
      daysAgo: 2,
    },
    {
      deficiency: "exchanger",
      title: "Heat exchanger cell replacement — rooftop unit",
      summary:
        "We found cracks in the heat exchanger on the dining room rooftop unit during the blower motor repair. Combustion readings are outside the safe range, so we would want this done before the unit is needed for heat.",
      status: "sent",
      daysAgo: 11,
    },
    {
      deficiency: "booster",
      title: "Rinse booster element — dish machine",
      summary:
        "The final rinse is only just making temperature and the booster element is scaled through. Replacing it will hold 180F and cut the recovery time between racks.",
      status: "approved",
      daysAgo: 7,
      decidedByName: "Avery Chen",
      decisionNote: "Approved by email. Asked us to schedule it for a Monday before service.",
    },
  ];

  for (const q of QUOTES) {
    const d = DEFICIENCIES.find((row) => row.ref === q.deficiency);
    const deficiencyId = deficiencyIds.get(q.deficiency);
    if (!d || !deficiencyId) continue;
    const [written] = await tx
      .select({
        customerId: schema.deficiencies.customerId,
        locationId: schema.deficiencies.locationId,
        assetId: schema.deficiencies.assetId,
      })
      .from(schema.deficiencies)
      .where(and(eq(schema.deficiencies.organizationId, orgId), eq(schema.deficiencies.id, deficiencyId)))
      .limit(1);
    const customerId = written?.customerId ?? null;

    const [org] = await tx
      .update(schema.organizations)
      .set({ quoteSeq: sql`${schema.organizations.quoteSeq} + 1` })
      .where(eq(schema.organizations.id, orgId))
      .returning({ seq: schema.organizations.quoteSeq });

    const [customer] = customerId
      ? await tx
          .select({ email: schema.customers.billingEmail })
          .from(schema.customers)
          .where(and(eq(schema.customers.organizationId, orgId), eq(schema.customers.id, customerId)))
          .limit(1)
      : [{ email: "" }];

    const sent = q.status !== "draft";
    const [quote] = await tx
      .insert(schema.quotes)
      .values({
        organizationId: orgId,
        number: formatQuoteNumber(org.seq),
        customerId,
        locationId: written?.locationId ?? null,
        assetId: written?.assetId ?? null,
        deficiencyId,
        title: q.title,
        summary: q.summary,
        status: q.status,
        validUntil: addDays(today, 30 - q.daysAgo),
        sentAt: sent ? on(q.daysAgo, 10) : null,
        sentToEmail: sent ? (customer?.email ?? "") : "",
        decidedAt: q.status === "approved" ? on(Math.max(0, q.daysAgo - 3), 14) : null,
        decidedByName: q.decidedByName ?? "",
        decisionNote: q.decisionNote ?? "",
        createdByUserId: userId,
        createdAt: on(q.daysAgo + 1, 16),
      })
      .returning({ id: schema.quotes.id });

    // The same function the Quote this button runs, so the lines read exactly
    // as they would have if the office had raised this from the write-up.
    const lines = quoteLinesFromDeficiency(
      {
        title: d.title,
        proposedParts: d.parts ?? [],
        estimatedLaborMinutes: d.laborMinutes ?? null,
        estimateCents: d.estimate === undefined ? null : dollars(d.estimate),
      },
      await laborRateFor(customerId),
    );
    for (const [position, line] of lines.entries()) {
      await tx.insert(schema.quoteLines).values({
        organizationId: orgId,
        quoteId: quote.id,
        position,
        kind: line.kind,
        description: line.description,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
      });
    }
  }

  // ------------------------------------------------- sales orders, invoices

  /**
   * Built, not written. refreshSalesOrder reads the parts and the hours off the
   * visits and prices them against the book and the customer's rate, which is
   * what happens when a technician finishes a job for real.
   */
  const orderFor = new Map<string, string>();
  for (const [ref, job] of work.jobs) {
    const id = await refreshSalesOrder(tx, orgId, job.workOrderId);
    if (id) orderFor.set(ref, id);
  }

  // One job priced and checked but not yet billed, so there is something to
  // raise an invoice from without seeding one first.
  const ready = orderFor.get("ready");
  if (ready) {
    await tx
      .update(schema.salesOrders)
      .set({ status: "ready", approvedByUserId: userId, approvedAt: on(3, 11) })
      .where(and(eq(schema.salesOrders.organizationId, orgId), eq(schema.salesOrders.id, ready)));
  }

  interface DemoInvoice {
    /** The job ref whose sales order this bills. */
    job: string;
    status: "sent" | "paid";
    terms: "net_15" | "net_30";
    issuedDaysAgo: number;
    paidDaysAgo?: number;
    paymentReference?: string;
    notes?: string;
  }

  // In the order they were issued, because the numbers come off a counter and
  // an invoice sequence that does not follow its own dates is the first thing
  // a bookkeeper notices.
  const INVOICES: DemoInvoice[] = [
    {
      // Due eleven days ago and still unpaid. This is the row the Invoices
      // page has to make impossible to miss.
      job: "overdue",
      status: "sent",
      terms: "net_30",
      issuedDaysAgo: 41,
      notes: "Chased by phone on the 14th. Accounts said it was in their next run.",
    },
    {
      job: "paid",
      status: "paid",
      terms: "net_30",
      issuedDaysAgo: 36,
      paidDaysAgo: 9,
      paymentReference: "Check 20431",
    },
    {
      job: "sent",
      status: "sent",
      terms: "net_15",
      issuedDaysAgo: 6,
    },
  ];

  for (const inv of INVOICES) {
    const job = work.jobs.get(inv.job);
    const orderId = orderFor.get(inv.job);
    if (!job || !orderId || !job.customerId) continue;

    const [customer] = await tx
      .select({ name: schema.customers.name, email: schema.customers.billingEmail })
      .from(schema.customers)
      .where(and(eq(schema.customers.organizationId, orgId), eq(schema.customers.id, job.customerId)))
      .limit(1);
    if (!customer) continue;

    const [org] = await tx
      .update(schema.organizations)
      .set({ invoiceSeq: sql`${schema.organizations.invoiceSeq} + 1` })
      .where(eq(schema.organizations.id, orgId))
      .returning({ seq: schema.organizations.invoiceSeq });

    const issuedOn = addDays(today, -inv.issuedDaysAgo);
    const [invoice] = await tx
      .insert(schema.invoices)
      .values({
        organizationId: orgId,
        number: formatInvoiceNumber(org.seq),
        customerId: job.customerId,
        customerName: customer.name,
        status: inv.status,
        terms: inv.terms,
        issuedOn,
        dueOn: dueDateFor(issuedOn, inv.terms),
        sentAt: on(inv.issuedDaysAgo, 9),
        sentToEmail: customer.email ?? "",
        paidAt: inv.paidDaysAgo === undefined ? null : on(inv.paidDaysAgo, 13),
        paymentReference: inv.paymentReference ?? "",
        notes: inv.notes ?? "",
        createdByUserId: userId,
        createdAt: on(inv.issuedDaysAgo, 9),
      })
      .returning({ id: schema.invoices.id });

    // The pointer lives on the sales order, because one invoice can carry
    // several jobs. Billing freezes the order, which is the whole reason an
    // invoice has no lines of its own.
    await tx
      .update(schema.salesOrders)
      .set({ status: "invoiced", invoiceId: invoice.id, approvedByUserId: userId, approvedAt: on(inv.issuedDaysAgo + 1, 11) })
      .where(and(eq(schema.salesOrders.organizationId, orgId), eq(schema.salesOrders.id, orderId)));
  }
}
