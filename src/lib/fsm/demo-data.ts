import { and, eq, sql } from "drizzle-orm";
import { schema, type Db } from "../../db";
import type { VisitOutcome, VisitStatus, WorkOrderPriority } from "../../db/schema";
import { addDays } from "../domain/dates";
import { formatWorkOrderNumber, rollUpWorkOrderStatus } from "../domain/work-orders";

// Sample field service work, loaded alongside the sample portfolio so the
// schedule board and the technician app have something to show on a fresh
// workspace. Everything is dated relative to the day it is loaded, so the board
// always opens on a believable day rather than an empty grid.
//
// Deliberately includes the awkward cases, because those are the ones worth
// looking at: a double-booked technician, a job nobody has scheduled, one that
// was cancelled, a four-hour install, and a finished job with time and parts
// already on it.

const TRADES = [
  { name: "Refrigeration", code: "REF" },
  { name: "HVAC", code: "HVA" },
  { name: "Cooking", code: "CKG" },
  { name: "Plumbing", code: "PLM" },
];

const CUSTOMERS = [
  { name: "Riverside Restaurant Group", accountRef: "RIV-001", poRequired: true, rate: 14500 },
  { name: "Harbor Hospitality", accountRef: "HAR-002", poRequired: false, rate: 13800 },
  { name: "Mesa Cantina Holdings", accountRef: "MES-003", poRequired: false, rate: null },
];

const TECHNICIANS = [
  { name: "J. Rivera", phone: "512-555-0101", trades: ["Refrigeration", "HVAC"], start: 360, end: 960, capacity: 480, active: true },
  { name: "T. Cole", phone: "512-555-0102", trades: ["HVAC"], start: 420, end: 1020, capacity: 480, active: true },
  { name: "M. Okafor", phone: "512-555-0103", trades: ["Cooking", "Plumbing"], start: 420, end: 1020, capacity: 450, active: true },
  { name: "S. Nguyen", phone: "512-555-0104", trades: ["Refrigeration"], start: 480, end: 1080, capacity: 480, active: true },
  { name: "D. Brooks", phone: "512-555-0105", trades: ["Plumbing", "HVAC"], start: 300, end: 900, capacity: 420, active: true },
  { name: "K. Alvarez", phone: "512-555-0106", trades: ["Cooking"], start: 420, end: 1020, capacity: 480, active: false },
];

/** A part off the van, named by its price book entry. */
interface DemoPartUse {
  item: string;
  quantity: number;
}

interface DemoJob {
  /**
   * A stable handle, for the jobs that other sample data hangs off: a sales
   * order and an invoice have to name a particular job, and a title is a
   * caption rather than a key.
   */
  ref?: string;
  title: string;
  problem: string;
  priority: WorkOrderPriority;
  trade: string;
  /** Index into the seeded location list. */
  site: number;
  /**
   * Which machine, by its ref in the sample portfolio. The jobs without one
   * take equipment round-robin, which is fine for a board full of today's
   * work; the finished jobs behind the invoices name theirs, because the
   * history on an asset is only worth reading if it is that asset's history.
   */
  asset?: string;
  po?: string;
  nte?: number;
  visits: {
    /** Days from today. */
    day?: number;
    tech?: string;
    start?: number;
    minutes?: number;
    status: VisitStatus;
    outcome?: VisitOutcome;
    workPerformed?: string;
    /** What was fitted. Becomes the part lines, and the draw-down off the van. */
    parts?: DemoPartUse[];
    /** Minutes on the clock, which become the labour and travel lines. */
    labor?: number;
    travel?: number;
  }[];
}

/**
 * Work that is already finished and paid for, or waiting to be.
 *
 * Separate from the list below only in that it is in the past: these go in
 * first so their numbers come out lower, the way they would have if the jobs
 * had really been raised in this order.
 *
 * Each carries the parts and the hours it took, because that is what a sales
 * order is assembled from. Seeding an invoice with lines typed straight onto
 * it would look right on the invoice and be a dead end everywhere else: no
 * part off a van, no hours against a technician, nothing to drill into.
 */
const HISTORY: DemoJob[] = [
  {
    ref: "paid",
    title: "Walk-in cooler compressor replacement",
    problem: "Cooler at 52F. Compressor locked out on overload.",
    priority: "emergency",
    trade: "Refrigeration",
    site: 0,
    asset: "AST-1001",
    po: "PO-87110",
    visits: [
      {
        day: -38,
        tech: "J. Rivera",
        start: 420,
        minutes: 300,
        status: "completed",
        outcome: "resolved",
        workPerformed: "Replaced the compressor, recovered and recharged, ran it down to 36F before leaving.",
        parts: [
          { item: "Compressor", quantity: 1 },
          { item: "Refrigerant recharge", quantity: 1 },
        ],
        labor: 240,
        travel: 45,
      },
    ],
  },
  {
    ref: "overdue",
    title: "Rooftop unit blower motor replacement",
    problem: "No airflow to the dining room. Motor seized.",
    priority: "urgent",
    trade: "HVAC",
    site: 0,
    asset: "AST-1002",
    visits: [
      {
        day: -44,
        tech: "T. Cole",
        start: 480,
        minutes: 210,
        status: "completed",
        outcome: "resolved",
        workPerformed: "Fitted a new blower motor and run capacitor. Belt and bearings checked, both fine.",
        parts: [
          { item: "Blower motor", quantity: 1 },
          { item: "Capacitor", quantity: 1 },
        ],
        labor: 165,
        travel: 30,
      },
    ],
  },
  {
    ref: "sent",
    title: "Ice machine evaporator plate replacement",
    problem: "Cloudy ice and low production. Plate scaled beyond cleaning.",
    priority: "standard",
    trade: "Refrigeration",
    site: 2,
    asset: "AST-1004",
    visits: [
      {
        day: -9,
        tech: "S. Nguyen",
        start: 510,
        minutes: 240,
        status: "completed",
        outcome: "resolved",
        workPerformed: "Swapped the evaporator plate, sanitised the bin and ran two harvest cycles clear.",
        parts: [{ item: "Evaporator plate", quantity: 1 }],
        labor: 195,
        travel: 30,
      },
    ],
  },
  {
    ref: "ready",
    title: "Walk-in cooler fan capacitor and door sweep",
    problem: "Condenser fan not starting on the first call for cooling.",
    priority: "standard",
    trade: "Refrigeration",
    // The same cooler as the compressor job six weeks earlier, so one machine
    // has more than one line of history on it.
    site: 0,
    asset: "AST-1001",
    visits: [
      {
        day: -4,
        tech: "D. Brooks",
        start: 360,
        minutes: 150,
        status: "completed",
        outcome: "resolved",
        workPerformed: "Replaced the fan capacitor and refitted the door sweep. Holding at -2F.",
        parts: [{ item: "Capacitor", quantity: 1 }],
        labor: 120,
        travel: 25,
      },
    ],
  },
];

const JOBS: DemoJob[] = [
  {
    title: "Walk-in cooler not holding temperature",
    problem: "Running at 48F since Friday evening. Product moved to the reach-in for now.",
    priority: "emergency",
    trade: "Refrigeration",
    site: 0,
    po: "PO-88412",
    nte: 250000,
    visits: [{ day: 0, tech: "J. Rivera", start: 420, minutes: 120, status: "on_site" }],
  },
  {
    title: "Rooftop unit short cycling",
    problem: "Dining room warm by mid-afternoon. Unit cuts out after a few minutes.",
    priority: "urgent",
    trade: "HVAC",
    site: 2,
    visits: [{ day: 0, tech: "T. Cole", start: 480, minutes: 180, status: "dispatched" }],
  },
  {
    title: "Fryer thermostat replacement",
    problem: "Oil temperature overshoots by 30 degrees.",
    priority: "standard",
    trade: "Cooking",
    site: 1,
    visits: [{ day: 0, tech: "M. Okafor", start: 540, minutes: 90, status: "accepted" }],
  },
  {
    // Two jobs on one technician at the same hour: dispatch did this on purpose
    // because the sites are adjacent, and the board has to show it clearly.
    title: "Ice machine producing cloudy ice",
    problem: "Guests complaining. Filter changed last month.",
    priority: "standard",
    trade: "Refrigeration",
    site: 0,
    visits: [{ day: 0, tech: "J. Rivera", start: 450, minutes: 90, status: "scheduled" }],
  },
  {
    title: "Prep sink draining slowly",
    problem: "Backing up during service.",
    priority: "standard",
    trade: "Plumbing",
    site: 3,
    visits: [{ day: 0, tech: "D. Brooks", start: 360, minutes: 120, status: "completed", outcome: "resolved", workPerformed: "Cleared a grease blockage in the branch line and flushed the trap." }],
  },
  {
    title: "Replace condenser fan motor",
    problem: "Motor seized. Part ordered and on the van.",
    priority: "urgent",
    trade: "Refrigeration",
    site: 4,
    visits: [{ day: 1, tech: "S. Nguyen", start: 480, minutes: 240, status: "scheduled" }],
  },
  {
    title: "Quarterly hood cleaning and filter swap",
    problem: "Scheduled maintenance.",
    priority: "scheduled",
    trade: "Cooking",
    site: 1,
    visits: [{ day: 1, tech: "M. Okafor", start: 600, minutes: 120, status: "scheduled" }],
  },
  {
    title: "Dish machine not reaching sanitising temperature",
    problem: "Final rinse reads 160F. Health inspection next week.",
    priority: "urgent",
    trade: "Plumbing",
    site: 2,
    visits: [{ day: 1, tech: "D. Brooks", start: 420, minutes: 150, status: "scheduled" }],
  },
  {
    title: "Reach-in freezer door gasket torn",
    problem: "Icing up around the frame.",
    priority: "standard",
    trade: "Refrigeration",
    site: 3,
    // Nobody has scheduled this yet: it sits in the backlog rail.
    visits: [{ status: "unassigned", minutes: 60 }],
  },
  {
    title: "Griddle igniter intermittent",
    problem: "Needs three or four tries to light in the morning.",
    priority: "standard",
    trade: "Cooking",
    site: 0,
    visits: [{ status: "unassigned", minutes: 90 }],
  },
  {
    title: "Annual refrigeration leak inspection",
    problem: "Compliance check across all units.",
    priority: "scheduled",
    trade: "Refrigeration",
    site: 4,
    visits: [{ status: "unassigned", minutes: 180 }],
  },
  {
    title: "Investigate noise from exhaust fan",
    problem: "Customer withdrew the request; building manager is handling it.",
    priority: "standard",
    trade: "HVAC",
    site: 2,
    visits: [{ day: -1, tech: "T. Cole", start: 540, minutes: 60, status: "cancelled" }],
  },
  {
    title: "Replace faulty temperature probe",
    problem: "Probe reading 10 degrees low.",
    priority: "standard",
    trade: "Refrigeration",
    site: 1,
    visits: [
      {
        day: -1,
        tech: "J. Rivera",
        start: 480,
        minutes: 120,
        status: "completed",
        outcome: "parts_needed",
        workPerformed: "Confirmed the probe is out of calibration. Correct part is not on the van; ordered for Thursday.",
      },
    ],
  },
];

/** One row of the sample price book, as it came back from the insert. */
export type PriceBookItem = typeof schema.priceBookItems.$inferSelect;

/** A job the rest of the sample data needs to be able to find again. */
export interface SeededJob {
  workOrderId: string;
  customerId: string | null;
  locationId: string | null;
  assetId: string | null;
  visitIds: string[];
  technicianId: string | null;
}

export interface SeededWork {
  customerIds: string[];
  tradeIds: Map<string, string>;
  technicianIds: Map<string, string>;
  /** Only the jobs that declared a ref. */
  jobs: Map<string, SeededJob>;
}

/**
 * Seeds customers, trades, technicians, work orders, visits, and the parts and
 * hours on the finished ones.
 *
 * Runs inside the sample-portfolio transaction and reuses its locations and
 * assets, so the field work points at the same equipment the financial side
 * already knows about. Returns what it made, because the quotes, sales orders
 * and invoices seeded after it have to hang off particular jobs.
 */
export async function seedFieldServiceData(
  tx: Db,
  orgId: string,
  userId: string,
  locationIds: string[],
  assets: Map<string, string>,
  priceBook: PriceBookItem[],
  today: string,
): Promise<SeededWork> {
  // Three customers over the first four sites. The fifth is left without one on
  // purpose, so the in-house case stays visible and exercised.
  const customerIds: string[] = [];
  for (const c of CUSTOMERS) {
    const [row] = await tx
      .insert(schema.customers)
      .values({
        organizationId: orgId,
        name: c.name,
        accountRef: c.accountRef,
        poRequired: c.poRequired,
        defaultLaborRateCents: c.rate,
        billingEmail: `accounts@${c.name.split(" ")[0].toLowerCase()}.example.com`,
        notes: "Sample data",
      })
      .onConflictDoNothing()
      .returning({ id: schema.customers.id });
    if (row) customerIds.push(row.id);
  }
  const empty: SeededWork = { customerIds, tradeIds: new Map(), technicianIds: new Map(), jobs: new Map() };
  if (customerIds.length === 0) return empty;

  const siteOwner = [0, 0, 1, 2]; // locations 0 and 1 share a customer
  for (let i = 0; i < siteOwner.length && i < locationIds.length; i++) {
    await tx
      .update(schema.locations)
      .set({
        customerId: customerIds[siteOwner[i]] ?? customerIds[0],
        contactName: ["Dana Pike", "Lou Marsh", "Avery Chen", "Sam Ortiz"][i],
        contactPhone: `512-555-02${String(i + 10)}`,
        accessNotes: [
          "Deliveries and service through the alley door; ask for the kitchen manager.",
          "Roof access via the back stairwell. Key is behind the host stand.",
          "Park in the loading bay. Gate code 4417.",
          "Service entrance on the north side; closed before 9am.",
        ][i],
      })
      .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.id, locationIds[i])));
  }

  const tradeIds = new Map<string, string>();
  for (const [index, t] of TRADES.entries()) {
    const [row] = await tx
      .insert(schema.trades)
      .values({ organizationId: orgId, name: t.name, code: t.code, sortOrder: index })
      .onConflictDoNothing()
      .returning({ id: schema.trades.id });
    if (row) tradeIds.set(t.name, row.id);
  }

  const technicianIds = new Map<string, string>();
  for (const [index, t] of TECHNICIANS.entries()) {
    const [row] = await tx
      .insert(schema.technicians)
      .values({
        organizationId: orgId,
        displayName: t.name,
        phone: t.phone,
        shiftStartMinute: t.start,
        shiftEndMinute: t.end,
        capacityMinutesPerDay: t.capacity,
        active: t.active,
        sortOrder: index,
        homeBaseLocationId: locationIds[index % locationIds.length] ?? null,
      })
      .returning({ id: schema.technicians.id });
    technicianIds.set(t.name, row.id);
    for (const tradeName of t.trades) {
      const tradeId = tradeIds.get(tradeName);
      if (tradeId) {
        await tx.insert(schema.technicianTrades).values({
          organizationId: orgId,
          technicianId: row.id,
          tradeId,
          level: tradeName === t.trades[0] ? 3 : 2,
        });
      }
    }
  }

  // Work order numbers come from the organization's counter, the same way a
  // real one does, so the sample data and anything created afterwards share one
  // sequence and cannot collide. History first, so the finished jobs carry the
  // lower numbers.
  const roundRobin = [...assets.values()];
  const byName = new Map(priceBook.map((item) => [item.name, item]));
  const jobs = new Map<string, SeededJob>();
  const allJobs = [...HISTORY, ...JOBS];

  for (const [index, job] of allJobs.entries()) {
    const [org] = await tx
      .update(schema.organizations)
      .set({ workOrderSeq: sql`${schema.organizations.workOrderSeq} + 1` })
      .where(eq(schema.organizations.id, orgId))
      .returning({ seq: schema.organizations.workOrderSeq });

    const locationId = locationIds[job.site] ?? null;
    const [site] = locationId
      ? await tx
          .select({ customerId: schema.locations.customerId })
          .from(schema.locations)
          .where(eq(schema.locations.id, locationId))
      : [{ customerId: null }];

    const assetId = job.asset ? (assets.get(job.asset) ?? null) : (roundRobin[index % roundRobin.length] ?? null);

    const [workOrder] = await tx
      .insert(schema.workOrders)
      .values({
        organizationId: orgId,
        number: formatWorkOrderNumber(org.seq),
        customerId: site?.customerId ?? null,
        locationId,
        assetId,
        tradeId: tradeIds.get(job.trade) ?? null,
        title: job.title,
        reportedProblem: `${job.problem} (sample data)`,
        priority: job.priority,
        status: "new",
        source: "sample",
        poNumber: job.po ?? "",
        nteCents: job.nte ?? null,
        requestedByName: ["Dana Pike", "Lou Marsh", "Avery Chen", "Sam Ortiz"][index % 4],
        requestedByPhone: "512-555-0199",
        promisedBy: job.priority === "emergency" ? new Date(`${today}T23:00:00`) : null,
        openedOn: addDays(today, Math.min(0, (job.visits[0]?.day ?? 0) - 1)),
        createdByUserId: userId,
      })
      .returning({ id: schema.workOrders.id });

    const visitIds: string[] = [];
    let firstTechnicianId: string | null = null;

    for (const [seq, v] of job.visits.entries()) {
      const technicianId = v.tech ? (technicianIds.get(v.tech) ?? null) : null;
      const scheduled = v.day !== undefined && technicianId !== null;
      // The day the trip actually happened, not today. A visit finished six
      // weeks ago whose completedAt said this afternoon made the history on
      // every asset read as though all of it happened at once.
      const on = scheduled ? addDays(today, v.day as number) : today;
      const at = (minute: number) =>
        new Date(`${on}T${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00`);
      const startMinute = scheduled ? (v.start ?? 480) : 480;

      const [visit] = await tx
        .insert(schema.visits)
        .values({
          organizationId: orgId,
          workOrderId: workOrder.id,
          technicianId: scheduled ? technicianId : null,
          seq: seq + 1,
          status: v.status,
          scheduledDate: scheduled ? on : null,
          startMinute: scheduled ? startMinute : null,
          durationMinutes: v.minutes ?? 120,
          outcome: v.outcome ?? null,
          workPerformed: v.workPerformed ?? "",
          arrivedAt: v.status === "on_site" || v.status === "completed" ? at(startMinute) : null,
          completedAt: v.status === "completed" ? at(startMinute + (v.minutes ?? 120)) : null,
          assignedByUserId: scheduled ? userId : null,
          assignedAt: scheduled ? new Date() : null,
        })
        .returning({ id: schema.visits.id });
      visitIds.push(visit.id);
      if (firstTechnicianId === null) firstTechnicianId = technicianId;

      // Parts fitted and hours worked. Priced off the book: cost is what it
      // cost, the low end of the range is what it is charged at.
      for (const use of v.parts ?? []) {
        const item = byName.get(use.item);
        if (!item) continue;
        await tx.insert(schema.visitParts).values({
          organizationId: orgId,
          visitId: visit.id,
          priceBookItemId: item.id,
          description: item.name,
          kind: "part",
          quantity: use.quantity,
          unitCostCents: item.unitCostCents,
          unitPriceCents: item.lowCents,
          source: "price_book",
          clientId: crypto.randomUUID(),
          createdByUserId: userId,
          createdAt: at(startMinute + 30),
        });
      }

      if (technicianId) {
        const clocks: { kind: "travel" | "labor"; minutes: number; from: number }[] = [];
        if (v.travel) clocks.push({ kind: "travel", minutes: v.travel, from: startMinute - v.travel });
        if (v.labor) clocks.push({ kind: "labor", minutes: v.labor, from: startMinute });
        for (const clock of clocks) {
          await tx.insert(schema.timeEntries).values({
            organizationId: orgId,
            visitId: visit.id,
            technicianId,
            kind: clock.kind,
            startedAt: at(clock.from),
            endedAt: at(clock.from + clock.minutes),
            minutes: clock.minutes,
            billable: true,
            clientId: crypto.randomUUID(),
            createdAt: at(clock.from + clock.minutes),
          });
        }
      }
    }

    // The stored status is a roll-up of the visits, never set by hand.
    const rows = await tx
      .select({ status: schema.visits.status, outcome: schema.visits.outcome })
      .from(schema.visits)
      .where(eq(schema.visits.workOrderId, workOrder.id));
    await tx
      .update(schema.workOrders)
      .set({ status: rollUpWorkOrderStatus(rows) })
      .where(eq(schema.workOrders.id, workOrder.id));

    if (job.ref) {
      jobs.set(job.ref, {
        workOrderId: workOrder.id,
        customerId: site?.customerId ?? null,
        locationId,
        assetId,
        visitIds,
        technicianId: firstTechnicianId,
      });
    }
  }

  return { customerIds, tradeIds, technicianIds, jobs };
}
