import "server-only";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { RecordKind, RecordStatus } from "@/db/schema";
import { auditQuote, type QuoteAudit } from "@/lib/domain/benchmark";
import { assessHealth, currentValueCents, warrantyStatus, type HealthResult } from "@/lib/domain/health";
import { coveringTerms } from "@/lib/domain/warranty";

// Read-side queries. Every function takes the organization ID from the
// signed-in user's context and filters on it; none of them check permissions,
// so call them only after requireUser()/authorize().

const { assets, locations, warrantyTerms, serviceRecords, lineItems, savingsEntries, users } = schema;

export type AssetRow = typeof assets.$inferSelect;
export type TermRow = typeof warrantyTerms.$inferSelect;
export type RecordRow = typeof serviceRecords.$inferSelect;
export type LineRow = typeof lineItems.$inferSelect;
export type LocationRow = typeof locations.$inferSelect;
export type PriceBookRow = typeof schema.priceBookItems.$inferSelect;

export interface PortfolioAsset extends AssetRow {
  locationName: string | null;
  terms: TermRow[];
  records: RecordRow[];
  health: HealthResult;
  warranty: ReturnType<typeof warrantyStatus>;
  currentValueCents: number | null;
}

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

function toPortfolioAsset(asset: AssetRow, locationName: string | null, terms: TermRow[], records: RecordRow[], asOf: string): PortfolioAsset {
  return {
    ...asset,
    locationName,
    terms,
    records,
    health: assessHealth({ ...asset, warrantyTerms: terms, records }, asOf),
    warranty: warrantyStatus(terms, asOf),
    currentValueCents: currentValueCents(asset, asOf),
  };
}

/** All active assets with their warranty terms, records, and computed health. */
export async function loadPortfolio(db: Db, orgId: string, asOf: string): Promise<PortfolioAsset[]> {
  const [rows, terms, records] = await Promise.all([
    db
      .select({ asset: assets, locationName: locations.name })
      .from(assets)
      .leftJoin(locations, eq(locations.id, assets.locationId))
      .where(and(eq(assets.organizationId, orgId), isNull(assets.archivedAt)))
      .orderBy(asc(assets.name)),
    db.select().from(warrantyTerms).where(eq(warrantyTerms.organizationId, orgId)).orderBy(asc(warrantyTerms.expiresOn)),
    db.select().from(serviceRecords).where(eq(serviceRecords.organizationId, orgId)).orderBy(desc(serviceRecords.issuedOn)),
  ]);
  const termsByAsset = groupBy(terms, (t) => t.assetId);
  const recordsByAsset = groupBy(records, (r) => r.assetId);
  return rows.map(({ asset, locationName }) =>
    toPortfolioAsset(asset, locationName, termsByAsset.get(asset.id) ?? [], recordsByAsset.get(asset.id) ?? [], asOf),
  );
}

export async function getAsset(db: Db, orgId: string, assetId: string, asOf: string): Promise<PortfolioAsset | null> {
  const [row] = await db
    .select({ asset: assets, locationName: locations.name })
    .from(assets)
    .leftJoin(locations, eq(locations.id, assets.locationId))
    .where(and(eq(assets.organizationId, orgId), eq(assets.id, assetId)))
    .limit(1);
  if (!row) return null;
  const [terms, records] = await Promise.all([
    db.select().from(warrantyTerms).where(and(eq(warrantyTerms.organizationId, orgId), eq(warrantyTerms.assetId, assetId))).orderBy(asc(warrantyTerms.expiresOn)),
    db.select().from(serviceRecords).where(and(eq(serviceRecords.organizationId, orgId), eq(serviceRecords.assetId, assetId))).orderBy(desc(serviceRecords.issuedOn)),
  ]);
  return toPortfolioAsset(row.asset, row.locationName, terms, records, asOf);
}

export interface AuditedRecord {
  record: RecordRow;
  asset: { id: string; name: string; category: string; locationName: string | null };
  lines: LineRow[];
  audit: QuoteAudit;
  /** Warranty terms that may cover this work (quotes and invoices alike). */
  coveredBy: TermRow[];
}

/** Quotes and invoices with their line items, fair-price audit, and possible warranty coverage. */
export async function loadRecords(
  db: Db,
  orgId: string,
  filter: { kind?: RecordKind; statuses?: RecordStatus[]; assetId?: string; recordId?: string } = {},
): Promise<AuditedRecord[]> {
  const conditions = [eq(serviceRecords.organizationId, orgId), isNull(assets.archivedAt)];
  if (filter.kind) conditions.push(eq(serviceRecords.kind, filter.kind));
  if (filter.statuses?.length) conditions.push(inArray(serviceRecords.status, filter.statuses));
  if (filter.assetId) conditions.push(eq(serviceRecords.assetId, filter.assetId));
  if (filter.recordId) conditions.push(eq(serviceRecords.id, filter.recordId));

  const rows = await db
    .select({
      record: serviceRecords,
      assetId: assets.id,
      assetName: assets.name,
      category: assets.category,
      locationName: locations.name,
    })
    .from(serviceRecords)
    .innerJoin(assets, eq(assets.id, serviceRecords.assetId))
    .leftJoin(locations, eq(locations.id, assets.locationId))
    .where(and(...conditions))
    .orderBy(desc(serviceRecords.issuedOn), desc(serviceRecords.createdAt));
  if (rows.length === 0) return [];

  const recordIds = rows.map((r) => r.record.id);
  const assetIds = [...new Set(rows.map((r) => r.assetId))];
  const [lines, terms] = await Promise.all([
    db.select().from(lineItems).where(and(eq(lineItems.organizationId, orgId), inArray(lineItems.recordId, recordIds))).orderBy(asc(lineItems.position)),
    db.select().from(warrantyTerms).where(and(eq(warrantyTerms.organizationId, orgId), inArray(warrantyTerms.assetId, assetIds))),
  ]);
  const linesByRecord = groupBy(lines, (l) => l.recordId);
  const termsByAsset = groupBy(terms, (t) => t.assetId);

  return rows.map((row) => {
    const recordLines = linesByRecord.get(row.record.id) ?? [];
    const workText = [row.record.description, ...recordLines.map((l) => l.description)].join(" \n ");
    return {
      record: row.record,
      asset: { id: row.assetId, name: row.assetName, category: row.category, locationName: row.locationName },
      lines: recordLines,
      audit: auditQuote(recordLines, row.record.totalCents),
      coveredBy: coveringTerms(termsByAsset.get(row.assetId) ?? [], row.record.issuedOn, workText),
    };
  });
}

export async function listLocations(db: Db, orgId: string): Promise<LocationRow[]> {
  return db.select().from(locations).where(eq(locations.organizationId, orgId)).orderBy(asc(locations.name));
}

export async function listVendorNames(db: Db, orgId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ name: serviceRecords.vendorName })
    .from(serviceRecords)
    .where(eq(serviceRecords.organizationId, orgId))
    .orderBy(asc(serviceRecords.vendorName));
  return rows.map((r) => r.name);
}

export async function listPriceBook(db: Db, orgId: string): Promise<PriceBookRow[]> {
  return db
    .select()
    .from(schema.priceBookItems)
    .where(eq(schema.priceBookItems.organizationId, orgId))
    .orderBy(asc(schema.priceBookItems.kind), asc(schema.priceBookItems.name));
}

export async function listSavings(db: Db, orgId: string) {
  return db
    .select({
      entry: savingsEntries,
      assetName: assets.name,
      createdByName: users.name,
    })
    .from(savingsEntries)
    .leftJoin(assets, eq(assets.id, savingsEntries.assetId))
    .leftJoin(users, eq(users.id, savingsEntries.createdByUserId))
    .where(eq(savingsEntries.organizationId, orgId))
    .orderBy(desc(savingsEntries.occurredOn), desc(savingsEntries.createdAt));
}

export async function getOrganization(db: Db, orgId: string) {
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1);
  return org ?? null;
}

export async function listTeam(db: Db, orgId: string) {
  return db
    .select({
      membershipId: schema.memberships.id,
      userId: users.id,
      name: users.name,
      email: users.email,
      role: schema.memberships.role,
      joinedAt: schema.memberships.createdAt,
    })
    .from(schema.memberships)
    .innerJoin(users, eq(users.id, schema.memberships.userId))
    .where(eq(schema.memberships.organizationId, orgId))
    .orderBy(asc(users.name));
}

export async function listAuditLog(db: Db, orgId: string, limit = 200) {
  return db
    .select({ entry: schema.auditLog, userName: users.name })
    .from(schema.auditLog)
    .leftJoin(users, eq(users.id, schema.auditLog.userId))
    .where(eq(schema.auditLog.organizationId, orgId))
    .orderBy(desc(schema.auditLog.createdAt))
    .limit(limit);
}

/** Active assets for pickers: id, name, and location. */
export async function listAssetOptions(db: Db, orgId: string) {
  const rows = await db
    .select({ id: assets.id, name: assets.name, locationName: locations.name })
    .from(assets)
    .leftJoin(locations, eq(locations.id, assets.locationId))
    .where(and(eq(assets.organizationId, orgId), isNull(assets.archivedAt)))
    .orderBy(asc(assets.name));
  return rows.map((r) => ({ id: r.id, label: r.locationName ? `${r.name} — ${r.locationName}` : r.name }));
}

export async function listImports(db: Db, orgId: string, limit = 20) {
  return db
    .select({ run: schema.imports, userName: users.name })
    .from(schema.imports)
    .leftJoin(users, eq(users.id, schema.imports.createdByUserId))
    .where(eq(schema.imports.organizationId, orgId))
    .orderBy(desc(schema.imports.createdAt))
    .limit(limit);
}
