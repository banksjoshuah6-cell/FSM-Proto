import { and, eq } from "drizzle-orm";
import { schema, type Db } from "../db";
import { addDays, daysBetween } from "./domain/dates";
import type { PriceBookEntry } from "./domain/pricebook";
import { seedCommerceData } from "./fsm/demo-commerce";
import { seedFieldServiceData, type PriceBookItem } from "./fsm/demo-data";

// A sample multi-location restaurant portfolio for demos and training. Dates
// are written relative to 2026-09-12 and shifted so the data always looks
// current on the day it's loaded.

const ANCHOR = "2026-09-12";

const LOCATIONS = [
  "Riverside Grill – Austin, TX",
  "Riverside Grill – Round Rock, TX",
  "Harbor Kitchen – Dallas, TX",
  "Harbor Kitchen – Plano, TX",
  "Mesa Cantina – San Antonio, TX",
];

interface DemoTerm {
  component: string;
  coversAll?: boolean;
  keywords?: string;
  expiresOn: string;
}
interface DemoAsset {
  ref: string;
  name: string;
  category: string;
  location: number;
  manufacturer: string;
  model: string;
  serial: string;
  installDate: string;
  purchaseCost: number;
  replacement: [number, number];
  terms: DemoTerm[];
}

const ASSETS: DemoAsset[] = [
  {
    ref: "AST-1001",
    name: "Walk-in Cooler Compressor",
    category: "Refrigeration",
    location: 0,
    manufacturer: "Kolpak",
    model: "KFT8-0612-FR",
    serial: "KP-88213",
    installDate: "2021-03-14",
    purchaseCost: 7200,
    replacement: [8200, 9800],
    terms: [
      { component: "Parts & Labor", coversAll: true, expiresOn: "2022-03-14" },
      { component: "Compressor", keywords: "compressor", expiresOn: "2026-03-14" },
    ],
  },
  {
    ref: "AST-1002",
    name: "Rooftop HVAC Unit — Dining Room",
    category: "HVAC",
    location: 0,
    manufacturer: "Trane",
    model: "YSC120",
    serial: "TR-45501",
    installDate: "2018-06-01",
    purchaseCost: 12800,
    replacement: [14500, 18900],
    terms: [
      { component: "Parts & Labor", coversAll: true, expiresOn: "2019-06-01" },
      { component: "Compressor", keywords: "compressor", expiresOn: "2023-06-01" },
      { component: "Heat Exchanger", keywords: "heat exchanger", expiresOn: "2028-06-01" },
    ],
  },
  {
    ref: "AST-1003",
    name: "6-Burner Range",
    category: "Cooking",
    location: 1,
    manufacturer: "Vulcan",
    model: "V6B36S",
    serial: "VC-90042",
    installDate: "2022-09-10",
    purchaseCost: 4800,
    replacement: [5400, 6300],
    terms: [
      { component: "Parts & Labor", coversAll: true, expiresOn: "2023-09-10" },
      { component: "Burners & Grates", keywords: "burner, grate", expiresOn: "2027-09-10" },
    ],
  },
  {
    ref: "AST-1004",
    name: "Ice Machine — Bar",
    category: "Ice Machine",
    location: 2,
    manufacturer: "Manitowoc",
    model: "IDT0620A",
    serial: "MW-11209",
    installDate: "2019-01-22",
    purchaseCost: 3100,
    replacement: [3600, 4400],
    terms: [
      { component: "Parts & Labor", coversAll: true, expiresOn: "2020-01-22" },
      { component: "Compressor & Evaporator", keywords: "compressor, evaporator", expiresOn: "2024-01-22" },
    ],
  },
  {
    ref: "AST-1005",
    name: "Conveyor Dish Machine",
    category: "Warewash",
    location: 2,
    manufacturer: "Hobart",
    model: "CLPS66E",
    serial: "HB-33871",
    installDate: "2020-05-19",
    purchaseCost: 9800,
    replacement: [11200, 13100],
    terms: [
      { component: "Parts & Labor", coversAll: true, expiresOn: "2021-05-19" },
      { component: "Tank & Motor", keywords: "tank, motor", expiresOn: "2025-05-19" },
    ],
  },
  {
    ref: "AST-1006",
    name: "Walk-in Freezer Unit",
    category: "Refrigeration",
    location: 3,
    manufacturer: "Kolpak",
    model: "KF8-0812-FR",
    serial: "KP-77410",
    installDate: "2014-11-08",
    purchaseCost: 8200,
    replacement: [9600, 11400],
    terms: [
      { component: "Parts & Labor", coversAll: true, expiresOn: "2015-11-08" },
      { component: "Compressor", keywords: "compressor", expiresOn: "2019-11-08" },
    ],
  },
  {
    ref: "AST-1007",
    name: "Rooftop HVAC Unit — Kitchen",
    category: "HVAC",
    location: 4,
    manufacturer: "Carrier",
    model: "48TC-D08",
    serial: "CR-66201",
    installDate: "2023-02-27",
    purchaseCost: 13500,
    replacement: [15800, 19200],
    terms: [
      { component: "Parts & Labor", coversAll: true, expiresOn: "2024-02-27" },
      { component: "Compressor", keywords: "compressor", expiresOn: "2028-02-27" },
      { component: "Heat Exchanger", keywords: "heat exchanger", expiresOn: "2033-02-27" },
    ],
  },
];

type DemoPrice = Omit<PriceBookEntry, "id" | "lowCents" | "highCents"> & {
  low: number;
  high: number;
  notes?: string;
  /** The manufacturer's number. What gets ordered, and what the shelf is labelled with. */
  sku?: string;
  /** What it costs to buy, in dollars. The low/high pair is what you charge. */
  cost?: number;
  /** Whether stock of it is held. Labour and travel never are. */
  stocked?: boolean;
};

const PRICE_BOOK: DemoPrice[] = [
  { name: "Blower motor", kind: "part", category: "HVAC", unit: "each", keywords: "fan motor", low: 1000, high: 1300, sku: "BM-4820", cost: 640, stocked: true },
  { name: "Capacitor", kind: "part", category: null, unit: "each", keywords: "", low: 80, high: 120, sku: "CAP-45-5", cost: 42, stocked: true },
  { name: "Igniter assembly", kind: "part", category: null, unit: "each", keywords: "igniter", low: 120, high: 160, sku: "IGN-2210", cost: 68, stocked: true },
  { name: "Burner assembly", kind: "part", category: "Cooking", unit: "each", keywords: "burner", low: 140, high: 190, sku: "BRN-636", cost: 86, stocked: true },
  { name: "Evaporator plate", kind: "part", category: "Ice Machine", unit: "each", keywords: "", low: 650, high: 850, sku: "EVP-0620", cost: 420, stocked: true },
  { name: "Refrigerant recharge", kind: "part", category: null, unit: "each", keywords: "", low: 150, high: 220, cost: 95 },
  { name: "Refrigerant + line set", kind: "part", category: null, unit: "each", keywords: "line set", low: 280, high: 380 },
  { name: "Compressor", kind: "part", category: "Refrigeration", unit: "each", keywords: "", low: 1800, high: 2200, sku: "CMP-R404-2T", cost: 1180, stocked: true },
  { name: "Blower motor replacement", kind: "labor", category: "HVAC", unit: "job", keywords: "blower motor", low: 560, high: 800, notes: "1.5–2.5 hrs typical" },
  { name: "Igniter replacement", kind: "labor", category: null, unit: "job", keywords: "", low: 160, high: 240, notes: "1–1.5 hrs typical" },
  { name: "Burner replacement", kind: "labor", category: "Cooking", unit: "job", keywords: "burner", low: 150, high: 240, notes: "1–1.5 hrs typical" },
  { name: "Evaporator plate replacement", kind: "labor", category: "Ice Machine", unit: "job", keywords: "evaporator", low: 320, high: 480, notes: "2–3 hrs typical" },
  { name: "Compressor replacement", kind: "labor", category: "Refrigeration", unit: "job", keywords: "compressor", low: 480, high: 720, notes: "3–4 hrs typical" },
  { name: "Diagnostic visit", kind: "labor", category: null, unit: "job", keywords: "diagnostic", low: 150, high: 220 },
  { name: "Trip charge", kind: "travel", category: null, unit: "trip", keywords: "travel, trip", low: 150, high: 250 },
  { name: "Trip charge", kind: "travel", category: "Ice Machine", unit: "trip", keywords: "travel, trip", low: 80, high: 120 },
];


const dollars = (n: number) => Math.round(n * 100);

/** Loads the sample company into an organization. Only call this for an organization with no assets. */
export async function seedDemoData(db: Db, orgId: string, userId: string, asOf: string): Promise<void> {
  const offset = daysBetween(ANCHOR, asOf);
  const shift = (iso: string) => addDays(iso, offset);

  await db.transaction(async (tx) => {
    // Sequential, not Promise.all. `tx` is one connection, so issuing these
    // together only queued them inside node-postgres while tripping its
    // "client.query() while already executing" deprecation — the same warning
    // refreshSalesOrder was raising. Awaiting each one also fixes the order
    // these sites are created in, which the pickers sort by.
    const locationIds: string[] = [];
    for (const name of LOCATIONS) {
      const [row] = await tx.insert(schema.locations).values({ organizationId: orgId, name }).onConflictDoNothing().returning({ id: schema.locations.id });
      if (row) {
        locationIds.push(row.id);
        continue;
      }
      const [existing] = await tx
        .select({ id: schema.locations.id })
        .from(schema.locations)
        .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.name, name)));
      locationIds.push(existing.id);
    }

    const priceBook: PriceBookItem[] = [];
    for (const p of PRICE_BOOK) {
      const [row] = await tx
        .insert(schema.priceBookItems)
        .values({
          organizationId: orgId,
          name: p.name,
          kind: p.kind,
          category: p.category,
          unit: p.unit,
          lowCents: dollars(p.low),
          highCents: dollars(p.high),
          sku: p.sku ?? null,
          unitCostCents: p.cost === undefined ? null : dollars(p.cost),
          stockTracked: p.stocked ?? false,
          keywords: p.keywords,
          notes: p.notes ?? "Sample data",
        })
        .returning();
      priceBook.push(row);
    }

    const assetIds = new Map<string, string>();
    for (const a of ASSETS) {
      const [asset] = await tx
        .insert(schema.assets)
        .values({
          organizationId: orgId,
          locationId: locationIds[a.location],
          name: a.name,
          category: a.category,
          manufacturer: a.manufacturer,
          model: a.model,
          serial: a.serial,
          installDate: shift(a.installDate),
          purchaseCostCents: dollars(a.purchaseCost),
          replacementLowCents: dollars(a.replacement[0]),
          replacementHighCents: dollars(a.replacement[1]),
          source: "sample",
          externalRef: a.ref,
        })
        .returning({ id: schema.assets.id });
      assetIds.set(a.ref, asset.id);

      for (const t of a.terms) {
        await tx.insert(schema.warrantyTerms).values({
          organizationId: orgId,
          assetId: asset.id,
          component: t.component,
          coversAll: t.coversAll ?? false,
          keywords: t.keywords ?? "",
          expiresOn: shift(t.expiresOn),
        });
      }
    }

    // The field service side: customers over these same sites, technicians, and
    // a few days of work orders and visits pointing at this same equipment.
    const work = await seedFieldServiceData(tx as Db, orgId, userId, locationIds, assetIds, priceBook, asOf);

    // Then the paperwork that comes off that work: stock, write-ups, quotes,
    // sales orders and invoices. Last, because every one of them hangs off a
    // job, a machine or a part that the two above had to create first.
    await seedCommerceData(
      tx as Db,
      orgId,
      userId,
      { locationIds, assets: assetIds, priceBook, work },
      asOf,
    );

    await tx.insert(schema.auditLog).values({ organizationId: orgId, userId, action: "Loaded the sample company" });
  });
}
