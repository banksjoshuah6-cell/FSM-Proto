import { and, eq } from "drizzle-orm";
import { schema, type Db } from "../db";
import type { LineKind, RecordStatus, SavingsType } from "../db/schema";
import { addDays, daysBetween } from "./domain/dates";
import { benchmarkFromEntry, matchPriceBook, type PriceBookEntry } from "./domain/pricebook";
import { seedFieldServiceData } from "./fsm/demo-data";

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
interface DemoRecord {
  kind: "quote" | "invoice";
  status: RecordStatus;
  vendor: string;
  doc: string;
  date: string;
  description: string;
  total?: number;
  lines?: { description: string; kind: LineKind; quantity: number; amount: number }[];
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
  records: DemoRecord[];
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
    records: [
      { kind: "invoice", status: "paid", vendor: "CoolAir Mechanical", doc: "INV-7730", date: "2026-07-02", description: "Compressor diagnostic + refrigerant recharge", total: 640 },
      { kind: "invoice", status: "paid", vendor: "CoolAir Mechanical", doc: "INV-7112", date: "2025-11-18", description: "Door gasket replacement", total: 210 },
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
    records: [
      {
        kind: "quote",
        status: "pending",
        vendor: "Apex HVAC Services",
        doc: "Q-2231",
        date: "2026-08-21",
        description: "Blower motor and capacitor replacement",
        lines: [
          { description: "Blower motor (OEM)", kind: "part", quantity: 1, amount: 1450 },
          { description: "Capacitor", kind: "part", quantity: 1, amount: 180 },
          { description: "Labor — 3.5 hrs", kind: "labor", quantity: 3.5, amount: 1200 },
          { description: "Travel", kind: "travel", quantity: 1, amount: 370 },
        ],
      },
      { kind: "invoice", status: "paid", vendor: "Apex HVAC Services", doc: "INV-5521", date: "2026-02-09", description: "Seasonal maintenance", total: 480 },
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
    records: [
      {
        kind: "quote",
        status: "pending",
        vendor: "Restaurant Equip Direct",
        doc: "E-0918",
        date: "2026-09-09",
        description: "Replace two cracked burners on the left side",
        lines: [
          { description: "Burner assembly", kind: "part", quantity: 2, amount: 380 },
          { description: "Labor — 1.5 hrs", kind: "labor", quantity: 1.5, amount: 210 },
        ],
      },
      { kind: "invoice", status: "unpaid", vendor: "Restaurant Equip Direct", doc: "INV-3304", date: "2026-06-14", description: "Igniter replacement, 2 burners", total: 145 },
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
    records: [
      {
        kind: "quote",
        status: "pending",
        vendor: "Frost Line Service",
        doc: "FL-4410",
        date: "2026-08-30",
        description: "Evaporator plate failure — replace",
        lines: [
          { description: "Evaporator plate (OEM)", kind: "part", quantity: 1, amount: 950 },
          { description: "Refrigerant recharge", kind: "part", quantity: 1, amount: 220 },
          { description: "Labor — 4 hrs", kind: "labor", quantity: 4, amount: 560 },
          { description: "Travel", kind: "travel", quantity: 1, amount: 120 },
        ],
      },
      { kind: "invoice", status: "paid", vendor: "Frost Line Service", doc: "FL-3981", date: "2025-09-04", description: "Descale + water filter service", total: 320 },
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
    records: [
      { kind: "invoice", status: "unpaid", vendor: "Hobart Service", doc: "HS-20771", date: "2026-05-02", description: "Wash pump motor replacement", total: 590 },
      { kind: "invoice", status: "paid", vendor: "Hobart Service", doc: "HS-19902", date: "2026-01-15", description: "Preventive service", total: 260 },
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
    records: [
      {
        kind: "quote",
        status: "pending",
        vendor: "CoolAir Mechanical",
        doc: "Q-7788",
        date: "2026-07-29",
        description: "Compressor failure — full replacement recommended",
        lines: [
          { description: "Compressor (OEM)", kind: "part", quantity: 1, amount: 2400 },
          { description: "Refrigerant + line set", kind: "part", quantity: 1, amount: 380 },
          { description: "Labor — 6 hrs", kind: "labor", quantity: 6, amount: 960 },
          { description: "Travel", kind: "travel", quantity: 1, amount: 360 },
        ],
      },
      { kind: "invoice", status: "paid", vendor: "CoolAir Mechanical", doc: "INV-6620", date: "2026-03-03", description: "Defrost timer and fan motor", total: 1850 },
      { kind: "invoice", status: "paid", vendor: "CoolAir Mechanical", doc: "INV-6011", date: "2025-10-21", description: "Condenser coil cleaning and refrigerant top-off", total: 1790 },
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
    records: [
      {
        kind: "quote",
        status: "pending",
        vendor: "Apex HVAC Services",
        doc: "Q-2290",
        date: "2026-09-05",
        description: "Igniter replacement and control board check",
        lines: [
          { description: "Control board diagnostic", kind: "labor", quantity: 1, amount: 220 },
          { description: "Igniter assembly", kind: "part", quantity: 1, amount: 180 },
          { description: "Labor — 2 hrs", kind: "labor", quantity: 2, amount: 200 },
          { description: "Travel", kind: "travel", quantity: 1, amount: 50 },
        ],
      },
      { kind: "invoice", status: "paid", vendor: "Apex HVAC Services", doc: "INV-5790", date: "2026-04-12", description: "Seasonal maintenance", total: 410 },
    ],
  },
];

type DemoPrice = Omit<PriceBookEntry, "id" | "lowCents" | "highCents"> & { low: number; high: number; notes?: string };

const PRICE_BOOK: DemoPrice[] = [
  { name: "Blower motor", kind: "part", category: "HVAC", unit: "each", keywords: "fan motor", low: 1000, high: 1300 },
  { name: "Capacitor", kind: "part", category: null, unit: "each", keywords: "", low: 80, high: 120 },
  { name: "Igniter assembly", kind: "part", category: null, unit: "each", keywords: "igniter", low: 120, high: 160 },
  { name: "Burner assembly", kind: "part", category: "Cooking", unit: "each", keywords: "burner", low: 140, high: 190 },
  { name: "Evaporator plate", kind: "part", category: "Ice Machine", unit: "each", keywords: "", low: 650, high: 850 },
  { name: "Refrigerant recharge", kind: "part", category: null, unit: "each", keywords: "", low: 150, high: 220 },
  { name: "Refrigerant + line set", kind: "part", category: null, unit: "each", keywords: "line set", low: 280, high: 380 },
  { name: "Compressor", kind: "part", category: "Refrigeration", unit: "each", keywords: "", low: 1800, high: 2200 },
  { name: "Blower motor replacement", kind: "labor", category: "HVAC", unit: "job", keywords: "blower motor", low: 560, high: 800, notes: "1.5–2.5 hrs typical" },
  { name: "Igniter replacement", kind: "labor", category: null, unit: "job", keywords: "", low: 160, high: 240, notes: "1–1.5 hrs typical" },
  { name: "Burner replacement", kind: "labor", category: "Cooking", unit: "job", keywords: "burner", low: 150, high: 240, notes: "1–1.5 hrs typical" },
  { name: "Evaporator plate replacement", kind: "labor", category: "Ice Machine", unit: "job", keywords: "evaporator", low: 320, high: 480, notes: "2–3 hrs typical" },
  { name: "Compressor replacement", kind: "labor", category: "Refrigeration", unit: "job", keywords: "compressor", low: 480, high: 720, notes: "3–4 hrs typical" },
  { name: "Diagnostic visit", kind: "labor", category: null, unit: "job", keywords: "diagnostic", low: 150, high: 220 },
  { name: "Trip charge", kind: "travel", category: null, unit: "trip", keywords: "travel, trip", low: 150, high: 250 },
  { name: "Trip charge", kind: "travel", category: "Ice Machine", unit: "trip", keywords: "travel, trip", low: 80, high: 120 },
];

const SAVINGS: { type: SavingsType; ref: string; date: string; amount: number; note: string }[] = [
  { type: "quote_negotiated", ref: "AST-1005", date: "2026-08-05", amount: 210, note: "Negotiated labor hours down from 6 to 3.5 on the wash pump motor replacement." },
  { type: "warranty_recovered", ref: "AST-1003", date: "2026-07-15", amount: 340, note: "Igniter assembly was still under manufacturer warranty — invoice credited." },
  { type: "repair_avoided", ref: "AST-1002", date: "2026-06-02", amount: 1150, note: "Repair-vs-replace analysis showed an earlier compressor quote wasn't justified; work deferred." },
  { type: "duplicate_prevented", ref: "AST-1007", date: "2026-05-20", amount: 410, note: "A second vendor call for the same issue was cancelled before dispatch." },
];

const dollars = (n: number) => Math.round(n * 100);

/** Loads the sample portfolio into an organization. Only call this for an organization with no assets. */
export async function seedDemoData(db: Db, orgId: string, userId: string, asOf: string): Promise<void> {
  const offset = daysBetween(ANCHOR, asOf);
  const shift = (iso: string) => addDays(iso, offset);

  await db.transaction(async (tx) => {
    const locationIds = await Promise.all(
      LOCATIONS.map(async (name) => {
        const [row] = await tx.insert(schema.locations).values({ organizationId: orgId, name }).onConflictDoNothing().returning({ id: schema.locations.id });
        if (row) return row.id;
        const [existing] = await tx
          .select({ id: schema.locations.id })
          .from(schema.locations)
          .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.name, name)));
        return existing.id;
      }),
    );

    const priceBook: PriceBookEntry[] = [];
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

      for (const r of a.records) {
        const total = r.lines ? r.lines.reduce((s, l) => s + dollars(l.amount), 0) : dollars(r.total!);
        const [record] = await tx
          .insert(schema.serviceRecords)
          .values({
            organizationId: orgId,
            assetId: asset.id,
            kind: r.kind,
            status: r.status,
            vendorName: r.vendor,
            docNumber: r.doc,
            issuedOn: shift(r.date),
            description: r.description,
            totalCents: total,
            originalTotalCents: total,
          })
          .returning({ id: schema.serviceRecords.id });
        if (r.lines) {
          await tx.insert(schema.lineItems).values(
            r.lines.map((l, position) => {
              const entry = matchPriceBook(l, a.category, priceBook, r.description);
              return {
                organizationId: orgId,
                recordId: record.id,
                position,
                description: l.description,
                kind: l.kind,
                quantity: l.quantity,
                amountCents: dollars(l.amount),
                ...(entry
                  ? { ...benchmarkFromEntry(entry, l.quantity), benchSource: "price_book", priceBookItemId: entry.id }
                  : { benchLowCents: null, benchHighCents: null, benchSource: null, priceBookItemId: null }),
              };
            }),
          );
        }
      }
    }

    for (const s of SAVINGS) {
      await tx.insert(schema.savingsEntries).values({
        organizationId: orgId,
        type: s.type,
        amountCents: dollars(s.amount),
        occurredOn: shift(s.date),
        assetId: assetIds.get(s.ref) ?? null,
        note: `${s.note} (sample data)`,
        createdByUserId: userId,
      });
    }

    // The field service side: customers over these same sites, technicians, and
    // a few days of work orders and visits pointing at this same equipment.
    await seedFieldServiceData(tx as Db, orgId, userId, locationIds, [...assetIds.values()], asOf);

    await tx.insert(schema.auditLog).values({ organizationId: orgId, userId, action: "Loaded the sample portfolio" });
  });
}
