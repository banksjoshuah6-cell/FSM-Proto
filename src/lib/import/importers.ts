import { and, eq, isNotNull } from "drizzle-orm";
import { schema, type Db } from "../../db";
import type { LineKind } from "../../db/schema";
import { normalizeCategory } from "../domain/categories";
import { normalizeDate } from "../domain/dates";
import { parseMoneyToCents } from "../domain/money";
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
      await db
        .update(schema.assets)
        .set({ ...values, archivedAt: null })
        .where(and(eq(schema.assets.organizationId, orgId), eq(schema.assets.id, assetId)));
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
            eq(schema.warrantyTerms.organizationId, orgId),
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
      await db
        .update(schema.priceBookItems)
        .set(values)
        .where(and(eq(schema.priceBookItems.organizationId, orgId), eq(schema.priceBookItems.id, id)));
      result.updated++;
    } else {
      const [created] = await db.insert(schema.priceBookItems).values({ ...values, organizationId: orgId }).returning({ id: schema.priceBookItems.id });
      byKey.set(keyOf(name, kind, category), created.id);
      result.imported++;
    }
  }
  return result;
}
