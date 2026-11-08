import "server-only";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";
import { assessHealth, warrantyStatus, type HealthResult } from "@/lib/domain/health";

// The equipment register, read the way a contractor needs it.
//
// The same tables used to be read as a portfolio you owned: what it is worth,
// what you have spent on it, what to budget for replacing it. None of that is
// a contractor's business. What is: whose equipment it is, when we were last
// there, what we have billed against it, and whether it is about to fail —
// because that last one is what justifies quoting a replacement.

const { assets, locations, customers, warrantyTerms, visits, workOrders, salesOrders, salesOrderLines, technicians } =
  schema;

export interface RegisterAsset {
  id: string;
  name: string;
  category: string;
  manufacturer: string;
  model: string;
  serial: string;
  installDate: string | null;
  usefulLifeYears: number | null;
  purchaseCostCents: number | null;
  replacementLowCents: number | null;
  replacementHighCents: number | null;
  externalRef: string | null;
  notes: string;
  locationId: string | null;
  locationName: string | null;
  customerId: string | null;
  customerName: string | null;
  warranty: ReturnType<typeof warrantyStatus>;
  health: HealthResult;
  /** What we have billed this customer for work on this unit. */
  billedCents: number;
  lastServicedAt: Date | null;
}

/** Money we have billed per asset, from sales orders that reached a customer. */
async function billedByAsset(db: Db, orgId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({
      assetId: workOrders.assetId,
      cents: sql<number>`coalesce(sum(round(${salesOrderLines.quantity} * ${salesOrderLines.unitPriceCents})), 0)::int`,
    })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId))
    .innerJoin(workOrders, eq(workOrders.id, salesOrders.workOrderId))
    .where(
      and(
        eq(salesOrderLines.organizationId, orgId),
        // A draft is still being argued over internally; it is not money we
        // have asked anyone for.
        inArray(salesOrders.status, ["ready", "invoiced"]),
        isNotNull(workOrders.assetId),
      ),
    )
    .groupBy(workOrders.assetId);
  return new Map(rows.filter((r) => r.assetId).map((r) => [r.assetId as string, Number(r.cents)]));
}

/** When we were last on site for each asset. */
async function lastServicedByAsset(db: Db, orgId: string): Promise<Map<string, Date>> {
  const rows = await db
    .select({ assetId: workOrders.assetId, at: sql<string | null>`max(${visits.completedAt})` })
    .from(visits)
    .innerJoin(workOrders, eq(workOrders.id, visits.workOrderId))
    .where(and(eq(visits.organizationId, orgId), eq(visits.status, "completed"), isNotNull(workOrders.assetId)))
    .groupBy(workOrders.assetId);
  return new Map(
    rows.filter((r) => r.assetId && r.at).map((r) => [r.assetId as string, new Date(r.at as string)]),
  );
}

async function termsByAsset(db: Db, orgId: string): Promise<Map<string, { id: string; component: string; coversAll: boolean; keywords: string; startsOn: string | null; expiresOn: string }[]>> {
  const rows = await db.select().from(warrantyTerms).where(eq(warrantyTerms.organizationId, orgId));
  const byAsset = new Map<string, typeof rows>();
  for (const t of rows) {
    const list = byAsset.get(t.assetId);
    if (list) list.push(t);
    else byAsset.set(t.assetId, [t]);
  }
  return byAsset;
}

export async function loadAssetRegister(db: Db, orgId: string, asOf: string): Promise<RegisterAsset[]> {
  const [rows, terms, billed, serviced] = await Promise.all([
    db
      .select({
        asset: assets,
        locationName: locations.name,
        customerId: customers.id,
        customerName: customers.name,
      })
      .from(assets)
      .leftJoin(locations, eq(locations.id, assets.locationId))
      .leftJoin(customers, eq(customers.id, locations.customerId))
      .where(and(eq(assets.organizationId, orgId), isNull(assets.archivedAt)))
      .orderBy(assets.name),
    termsByAsset(db, orgId),
    billedByAsset(db, orgId),
    lastServicedByAsset(db, orgId),
  ]);

  return rows.map(({ asset, locationName, customerId, customerName }) => {
    const assetTerms = terms.get(asset.id) ?? [];
    return {
      id: asset.id,
      name: asset.name,
      category: asset.category,
      manufacturer: asset.manufacturer,
      model: asset.model,
      serial: asset.serial,
      installDate: asset.installDate,
      usefulLifeYears: asset.usefulLifeYears,
      purchaseCostCents: asset.purchaseCostCents,
      replacementLowCents: asset.replacementLowCents,
      replacementHighCents: asset.replacementHighCents,
      externalRef: asset.externalRef,
      notes: asset.notes,
      locationId: asset.locationId,
      locationName,
      customerId,
      customerName,
      warranty: warrantyStatus(assetTerms, asOf),
      health: assessHealth(
        {
          category: asset.category,
          installDate: asset.installDate,
          usefulLifeYears: asset.usefulLifeYears,
          replacementLowCents: asset.replacementLowCents,
          warrantyTerms: assetTerms,
          repairSpendCents: billed.get(asset.id) ?? 0,
        },
        asOf,
      ),
      billedCents: billed.get(asset.id) ?? 0,
      lastServicedAt: serviced.get(asset.id) ?? null,
    };
  });
}

export interface AssetDetail extends RegisterAsset {
  terms: { id: string; component: string; coversAll: boolean; keywords: string; startsOn: string | null; expiresOn: string }[];
  history: {
    visitId: string;
    completedAt: Date | null;
    workPerformed: string;
    outcome: string | null;
    workOrderId: string;
    number: string;
    title: string;
    technicianName: string | null;
  }[];
}

export async function getAssetDetail(db: Db, orgId: string, assetId: string, asOf: string): Promise<AssetDetail | null> {
  const register = await loadAssetRegister(db, orgId, asOf);
  const found = register.find((a) => a.id === assetId);
  if (!found) return null;

  const [terms, history] = await Promise.all([
    db.select().from(warrantyTerms).where(and(eq(warrantyTerms.organizationId, orgId), eq(warrantyTerms.assetId, assetId))),
    db
      .select({
        visitId: visits.id,
        completedAt: visits.completedAt,
        workPerformed: visits.workPerformed,
        outcome: visits.outcome,
        workOrderId: workOrders.id,
        number: workOrders.number,
        title: workOrders.title,
        technicianName: technicians.displayName,
      })
      .from(visits)
      .innerJoin(workOrders, eq(workOrders.id, visits.workOrderId))
      .leftJoin(technicians, eq(technicians.id, visits.technicianId))
      .where(and(eq(visits.organizationId, orgId), eq(workOrders.assetId, assetId), eq(visits.status, "completed")))
      .orderBy(desc(visits.completedAt))
      .limit(20),
  ]);

  return { ...found, terms, history };
}

/** The bare row, for the edit form. */
export async function getAssetRow(db: Db, orgId: string, assetId: string) {
  const [row] = await db
    .select()
    .from(assets)
    .where(and(eq(assets.organizationId, orgId), eq(assets.id, assetId)))
    .limit(1);
  return row ?? null;
}
