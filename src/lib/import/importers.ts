import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { schema, type Db } from "../../db";
import type { LineKind, RecordStatus } from "../../db/schema";
import { normalizeCategory } from "../domain/categories";
import { normalizeDate } from "../domain/dates";
import { parseMoneyToCents } from "../domain/money";
import { benchmarkFromEntry, matchPriceBook, type PriceBookEntry } from "../domain/pricebook";
import { suggestTermDefaults } from "../domain/warranty";
import { cellReader } from "./columns";
import type { Row } from "./parse";

export interface ImportResult {
  total: number;
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}

const newResult = (total: number): ImportResult => ({ total, imported: 0, updated: 0, skipped: 0, errors: [] });

function str(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (v instanceof Date) return normalizeDate(v) ?? "";
  return String(v).trim();
}

/** Money cell: blank → null; invalid → "bad". Excel numbers are dollars. */
function money(v: unknown): number | null | "bad" {
  if (v === undefined || v === null || str(v) === "") return null;
  const cents = typeof v === "number" ? Math.round(v * 100) : parseMoneyToCents(str(v));
  return cents === null || cents < 0 ? "bad" : cents;
}

function date(v: unknown): string | null | "bad" {
  if (v === undefined || v === null || str(v) === "") return null;
  return normalizeDate(v) ?? "bad";
}

export function lineKindFrom(v: unknown): LineKind {
  const s = str(v).toLowerCase();
  if (/lab(ou)?r|hour|hrs|tech/.test(s)) return "labor";
  if (/travel|trip|mileage|truck|dispatch/.test(s)) return "travel";
  if (/part|material|equip/.test(s)) return "part";
  return s ? "other" : "part";
}

function unitFrom(v: unknown, kind: LineKind): string {
  const s = str(v).toLowerCase();
  if (/job|flat|task/.test(s)) return "job";
  if (/hour|hr/.test(s)) return "hour";
  if (/trip|visit/.test(s)) return "trip";
  if (/each|ea|unit/.test(s)) return "each";
  return kind === "labor" ? "hour" : kind === "travel" ? "trip" : "each";
}

/**
 * Site names are only unique within one customer, so a spreadsheet name could
 * match several sites. An import has no customer column, so it prefers an
 * in-house site, then any single match, and only creates an in-house site when
 * the name is genuinely new. An ambiguous name is never silently attached to one
 * customer's site at random.
 */
async function locationResolver(db: Db, orgId: string) {
  const rows = await db.select().from(schema.locations).where(eq(schema.locations.organizationId, orgId));
  const byName = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = row.name.toLowerCase();
    const list = byName.get(key);
    if (list) list.push(row);
    else byName.set(key, [row]);
  }
  return async (name: string): Promise<string | null> => {
    if (!name) return null;
    const matches = byName.get(name.toLowerCase());
    if (matches?.length) {
      const inHouse = matches.find((m) => m.customerId === null);
      return (inHouse ?? matches[0]).id;
    }
    const [created] = await db
      .insert(schema.locations)
      .values({ organizationId: orgId, customerId: null, name })
      .returning({ id: schema.locations.id });
    byName.set(name.toLowerCase(), [{ ...created, name, customerId: null } as (typeof rows)[number]]);
    return created.id;
  };
}

export async function importAssets(db: Db, orgId: string, rows: Row[]): Promise<ImportResult> {
  const result = newResult(rows.length);
  const resolveLocation = await locationResolver(db, orgId);
  const existing = new Map(
    (
      await db
        .select({ id: schema.assets.id, ref: schema.assets.externalRef })
        .from(schema.assets)
        .where(and(eq(schema.assets.organizationId, orgId), isNotNull(schema.assets.externalRef)))
    ).map((a) => [a.ref!, a.id]),
  );

  for (const [i, row] of rows.entries()) {
    const at = `Row ${i + 2}`;
    const get = cellReader("assets", row);
    const name = str(get("name"));
    if (!name) {
      result.errors.push(`${at}: missing asset name.`);
      result.skipped++;
      continue;
    }
    const purchase = money(get("purchase_cost"));
    const low = money(get("replacement_low"));
    const high = money(get("replacement_high"));
    const installDate = date(get("install_date"));
    const warrantyExpires = date(get("warranty_expires"));
    const lifeText = str(get("useful_life_years"));
    const life = lifeText ? Number(lifeText) : null;
    const problems = [
      purchase === "bad" && "purchase_cost isn't a dollar amount",
      low === "bad" && "replacement_low isn't a dollar amount",
      high === "bad" && "replacement_high isn't a dollar amount",
      installDate === "bad" && "install_date isn't a date",
      warrantyExpires === "bad" && "warranty_expires isn't a date",
      life !== null && !(Number.isInteger(life) && life > 0 && life < 100) && "useful_life_years isn't a whole number of years",
    ].filter(Boolean);
    if (problems.length) {
      result.errors.push(`${at} (${name}): ${problems.join("; ")}.`);
      result.skipped++;
      continue;
    }

    const values = {
      name,
      category: normalizeCategory(get("category")),
      locationId: await resolveLocation(str(get("location"))),
      manufacturer: str(get("manufacturer")),
      model: str(get("model")),
      serial: str(get("serial")),
      installDate: installDate as string | null,
      purchaseCostCents: purchase as number | null,
      replacementLowCents: low as number | null,
      replacementHighCents: high as number | null,
      usefulLifeYears: life,
      notes: str(get("notes")),
    };
    const ref = str(get("external_id")) || null;

    let assetId: string;
    if (ref && existing.has(ref)) {
      assetId = existing.get(ref)!;
      await db.update(schema.assets).set({ ...values, archivedAt: null }).where(eq(schema.assets.id, assetId));
      result.updated++;
    } else {
      const [created] = await db
        .insert(schema.assets)
        .values({ ...values, organizationId: orgId, externalRef: ref, source: "import" })
        .returning({ id: schema.assets.id });
      assetId = created.id;
      if (ref) existing.set(ref, assetId);
      result.imported++;
    }

    if (warrantyExpires) {
      const component = str(get("warranty_component")) || "Parts & Labor";
      const [dupe] = await db
        .select({ id: schema.warrantyTerms.id })
        .from(schema.warrantyTerms)
        .where(
          and(
            eq(schema.warrantyTerms.assetId, assetId),
            eq(schema.warrantyTerms.component, component),
            eq(schema.warrantyTerms.expiresOn, warrantyExpires as string),
          ),
        )
        .limit(1);
      if (!dupe) {
        await db.insert(schema.warrantyTerms).values({
          organizationId: orgId,
          assetId,
          component,
          ...suggestTermDefaults(component),
          expiresOn: warrantyExpires as string,
        });
      }
    }
  }
  return result;
}

interface PendingLine {
  description: string;
  kind: LineKind;
  quantity: number;
  amountCents: number;
}

export async function importRecords(db: Db, orgId: string, rows: Row[], priceBook: PriceBookEntry[]): Promise<ImportResult> {
  const assets = await db
    .select({ id: schema.assets.id, name: schema.assets.name, ref: schema.assets.externalRef, category: schema.assets.category })
    .from(schema.assets)
    .where(and(eq(schema.assets.organizationId, orgId), isNull(schema.assets.archivedAt)));
  const byRef = new Map(assets.filter((a) => a.ref).map((a) => [a.ref!, a]));
  const byName = new Map<string, typeof assets>();
  for (const a of assets) byName.set(a.name.toLowerCase(), [...(byName.get(a.name.toLowerCase()) ?? []), a]);

  const existingDocs = new Set(
    (
      await db
        .select({ kind: schema.serviceRecords.kind, vendor: schema.serviceRecords.vendorName, doc: schema.serviceRecords.docNumber })
        .from(schema.serviceRecords)
        .where(and(eq(schema.serviceRecords.organizationId, orgId), isNotNull(schema.serviceRecords.docNumber)))
    ).map((d) => `${d.kind}|${d.vendor.toLowerCase()}|${d.doc}`),
  );

  // Group rows into documents.
  interface Doc {
    rowNumbers: number[];
    kind: "quote" | "invoice";
    vendor: string;
    docNumber: string | null;
    issuedOn: string;
    asset: (typeof assets)[number];
    status: RecordStatus;
    description: string;
    total: number | null;
    lines: PendingLine[];
    error?: string;
  }
  const docs = new Map<string, Doc>();
  const result = newResult(0);

  for (const [i, row] of rows.entries()) {
    const at = `Row ${i + 2}`;
    const get = cellReader("records", row);
    const typeText = str(get("type")).toLowerCase();
    const kind = /quote|estimate|proposal|bid/.test(typeText) ? "quote" : /invoice|bill/.test(typeText) ? "invoice" : null;
    const vendor = str(get("vendor"));
    const issuedOn = date(get("date"));
    if (!kind || !vendor || !issuedOn || issuedOn === "bad") {
      result.errors.push(
        `${at}: ${[!kind && "type must be quote or invoice", !vendor && "missing vendor", (!issuedOn || issuedOn === "bad") && "missing or invalid date"].filter(Boolean).join("; ")}.`,
      );
      continue;
    }
    const docNumber = str(get("doc_number")) || null;
    const key = docNumber ? `${kind}|${vendor.toLowerCase()}|${docNumber}` : `row-${i}`;

    let doc = docs.get(key);
    if (!doc) {
      const ref = str(get("asset_external_id"));
      const assetName = str(get("asset_name"));
      let asset = ref ? byRef.get(ref) : undefined;
      let assetError: string | undefined;
      if (!asset && assetName) {
        const matches = byName.get(assetName.toLowerCase()) ?? [];
        if (matches.length === 1) asset = matches[0];
        else if (matches.length > 1) assetError = `more than one asset is named “${assetName}”; add asset_external_id`;
      }
      if (!asset) {
        result.errors.push(`${at}: ${assetError ?? `no asset matches ${ref ? `external ID “${ref}”` : assetName ? `“${assetName}”` : "(no asset given)"}`}.`);
        docs.set(key, { error: "asset" } as Doc);
        continue;
      }
      const statusText = str(get("status")).toLowerCase();
      const status: RecordStatus =
        kind === "quote"
          ? /approv|accept/.test(statusText)
            ? "approved"
            : /declin|reject/.test(statusText)
              ? "declined"
              : "pending"
          : /paid|closed/.test(statusText) && !/unpaid/.test(statusText)
            ? "paid"
            : "unpaid";
      const total = money(get("total"));
      doc = {
        rowNumbers: [],
        kind,
        vendor,
        docNumber,
        issuedOn,
        asset,
        status,
        description: str(get("description")),
        total: total === "bad" ? null : total,
        lines: [],
      };
      docs.set(key, doc);
    }
    if (doc.error) continue;
    doc.rowNumbers.push(i + 2);

    const lineDescription = str(get("line_description"));
    const lineAmount = money(get("line_amount"));
    if (lineDescription || lineAmount !== null) {
      if (lineAmount === null || lineAmount === "bad") {
        doc.error = `${at}: line “${lineDescription}” needs a dollar line_amount.`;
        continue;
      }
      const qtyText = str(get("quantity"));
      const quantity = qtyText ? Number(qtyText) : 1;
      if (!(quantity > 0)) {
        doc.error = `${at}: quantity must be a number above 0.`;
        continue;
      }
      doc.lines.push({ description: lineDescription || "Line item", kind: lineKindFrom(get("line_type")), quantity, amountCents: lineAmount });
    }
  }

  for (const doc of docs.values()) {
    if (doc.error === "asset") {
      result.total++;
      result.skipped++;
      continue;
    }
    result.total++;
    if (doc.error) {
      result.errors.push(doc.error);
      result.skipped++;
      continue;
    }
    if (doc.docNumber && existingDocs.has(`${doc.kind}|${doc.vendor.toLowerCase()}|${doc.docNumber}`)) {
      result.skipped++;
      continue;
    }
    const totalCents = doc.lines.length ? doc.lines.reduce((s, l) => s + l.amountCents, 0) : doc.total;
    if (totalCents === null) {
      result.errors.push(`Rows ${doc.rowNumbers.join(", ")}: ${doc.vendor} ${doc.kind} has no line amounts or total.`);
      result.skipped++;
      continue;
    }

    await db.transaction(async (tx) => {
      const [record] = await tx
        .insert(schema.serviceRecords)
        .values({
          organizationId: orgId,
          assetId: doc.asset.id,
          kind: doc.kind,
          status: doc.status,
          vendorName: doc.vendor,
          docNumber: doc.docNumber,
          issuedOn: doc.issuedOn,
          description: doc.description,
          totalCents,
          originalTotalCents: totalCents,
        })
        .returning({ id: schema.serviceRecords.id });
      if (doc.lines.length) {
        await tx.insert(schema.lineItems).values(
          doc.lines.map((l, position) => {
            const entry = matchPriceBook(l, doc.asset.category, priceBook, doc.description);
            return {
              organizationId: orgId,
              recordId: record.id,
              position,
              ...l,
              ...(entry
                ? { ...benchmarkFromEntry(entry, l.quantity), benchSource: "price_book", priceBookItemId: entry.id }
                : { benchLowCents: null, benchHighCents: null, benchSource: null, priceBookItemId: null }),
            };
          }),
        );
      }
    });
    if (doc.docNumber) existingDocs.add(`${doc.kind}|${doc.vendor.toLowerCase()}|${doc.docNumber}`);
    result.imported++;
  }
  return result;
}

export async function importPriceBook(db: Db, orgId: string, rows: Row[]): Promise<ImportResult> {
  const result = newResult(rows.length);
  const existing = await db.select().from(schema.priceBookItems).where(eq(schema.priceBookItems.organizationId, orgId));
  const keyOf = (name: string, kind: string, category: string | null) => `${name.toLowerCase()}|${kind}|${category ?? ""}`;
  const byKey = new Map(existing.map((e) => [keyOf(e.name, e.kind, e.category), e.id]));

  for (const [i, row] of rows.entries()) {
    const at = `Row ${i + 2}`;
    const get = cellReader("price_book", row);
    const name = str(get("name"));
    const low = money(get("low"));
    const high = money(get("high"));
    if (!name || low === null || high === null || low === "bad" || high === "bad" || low > high) {
      result.errors.push(
        `${at}: ${[!name && "missing name", (low === null || low === "bad") && "low must be a dollar amount", (high === null || high === "bad") && "high must be a dollar amount", typeof low === "number" && typeof high === "number" && low > high && "low is more than high"].filter(Boolean).join("; ")}.`,
      );
      result.skipped++;
      continue;
    }
    const kind = lineKindFrom(get("type"));
    const categoryText = str(get("category"));
    const category = categoryText && !/^(any|all)$/i.test(categoryText) ? normalizeCategory(categoryText) : null;
    const values = { name, kind, category, unit: unitFrom(get("unit"), kind), lowCents: low, highCents: high, keywords: str(get("keywords")), notes: str(get("notes")) };
    const id = byKey.get(keyOf(name, kind, category));
    if (id) {
      await db.update(schema.priceBookItems).set(values).where(eq(schema.priceBookItems.id, id));
      result.updated++;
    } else {
      const [created] = await db.insert(schema.priceBookItems).values({ ...values, organizationId: orgId }).returning({ id: schema.priceBookItems.id });
      byKey.set(keyOf(name, kind, category), created.id);
      result.imported++;
    }
  }
  return result;
}
