import "server-only";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { StockLocationKind, StockMoveReason } from "@/db/schema";
import { round } from "@/lib/domain/inventory";

// Reading stock. Writing it lives in src/app/(app)/inventory/actions.ts.
//
// Balances are summed in Postgres rather than folded in memory, because the
// movement ledger grows without limit while the balance set stays roughly
// (items x places). foldBalances in the domain module does the same arithmetic
// for callers that already hold movements, and the two agree by construction:
// both are a plain sum of signed quantities.

const { stockLocations, stockMovements, priceBookItems, technicians, locations, users } = schema;

export interface StockLocationRow {
  id: string;
  kind: StockLocationKind;
  name: string;
  technicianId: string | null;
  technicianName: string | null;
  locationId: string | null;
  locationName: string | null;
  notes: string;
  active: boolean;
}

export async function listStockLocations(db: Db, orgId: string, onlyActive = false): Promise<StockLocationRow[]> {
  const rows = await db
    .select({
      id: stockLocations.id,
      kind: stockLocations.kind,
      name: stockLocations.name,
      technicianId: stockLocations.technicianId,
      technicianName: technicians.displayName,
      locationId: stockLocations.locationId,
      locationName: locations.name,
      notes: stockLocations.notes,
      active: stockLocations.active,
    })
    .from(stockLocations)
    .leftJoin(technicians, eq(technicians.id, stockLocations.technicianId))
    .leftJoin(locations, eq(locations.id, stockLocations.locationId))
    .where(eq(stockLocations.organizationId, orgId))
    .orderBy(asc(stockLocations.kind), asc(stockLocations.name));
  return onlyActive ? rows.filter((row) => row.active) : rows;
}

/** One place, for its own page. */
export async function getStockLocation(db: Db, orgId: string, id: string): Promise<StockLocationRow | null> {
  const all = await listStockLocations(db, orgId);
  return all.find((row) => row.id === id) ?? null;
}

/** The van a technician draws from, or null when they have not been given one. */
export async function vanForTechnician(db: Db, orgId: string, technicianId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: stockLocations.id })
    .from(stockLocations)
    .where(
      and(
        eq(stockLocations.organizationId, orgId),
        eq(stockLocations.technicianId, technicianId),
        eq(stockLocations.kind, "van"),
        eq(stockLocations.active, true),
      ),
    )
    .orderBy(asc(stockLocations.createdAt))
    .limit(1);
  return row?.id ?? null;
}

export interface StockOnHandRow {
  priceBookItemId: string;
  name: string;
  sku: string | null;
  unitCostCents: number | null;
  stockLocationId: string;
  stockLocationName: string;
  stockLocationKind: StockLocationKind;
  quantity: number;
}

/**
 * On hand, one row per item per place.
 *
 * Inner-joined to the item and the place, so a movement whose item was deleted
 * drops out rather than rendering as a blank row — the movement cascades with
 * the item anyway, this is belt and braces.
 */
export async function listStockOnHand(db: Db, orgId: string): Promise<StockOnHandRow[]> {
  const rows = await db
    .select({
      priceBookItemId: stockMovements.priceBookItemId,
      name: priceBookItems.name,
      sku: priceBookItems.sku,
      unitCostCents: priceBookItems.unitCostCents,
      stockLocationId: stockMovements.stockLocationId,
      stockLocationName: stockLocations.name,
      stockLocationKind: stockLocations.kind,
      quantity: sql<number>`sum(${stockMovements.quantity})`,
    })
    .from(stockMovements)
    .innerJoin(priceBookItems, eq(priceBookItems.id, stockMovements.priceBookItemId))
    .innerJoin(stockLocations, eq(stockLocations.id, stockMovements.stockLocationId))
    .where(eq(stockMovements.organizationId, orgId))
    .groupBy(
      stockMovements.priceBookItemId,
      priceBookItems.name,
      priceBookItems.sku,
      priceBookItems.unitCostCents,
      stockMovements.stockLocationId,
      stockLocations.name,
      stockLocations.kind,
    )
    .orderBy(asc(priceBookItems.name), asc(stockLocations.name));

  // sum() comes back as a string from the driver for numeric aggregates.
  return rows.map((row) => ({ ...row, quantity: round(Number(row.quantity)) }));
}

export interface StockItemRow {
  id: string;
  name: string;
  sku: string | null;
  unitCostCents: number | null;
  stockTracked: boolean;
}

/**
 * Every part stock is kept of.
 *
 * Driven by the catalogue, not the ledger. listStockOnHand can only return an
 * item that has already moved, which left the one page holding the Receive
 * form reachable only from a row that required a movement to exist — and that
 * page was the only place a movement could be made. A part you have said you
 * keep is a thing you should be able to open on the day you say it.
 *
 * Items that are no longer flagged but still have movements are included, so
 * un-ticking the box never hides stock that physically exists.
 */
export async function listStockItems(db: Db, orgId: string): Promise<StockItemRow[]> {
  const moved = db
    .select({ id: stockMovements.priceBookItemId })
    .from(stockMovements)
    .where(eq(stockMovements.organizationId, orgId));

  return db
    .select({
      id: priceBookItems.id,
      name: priceBookItems.name,
      sku: priceBookItems.sku,
      unitCostCents: priceBookItems.unitCostCents,
      stockTracked: priceBookItems.stockTracked,
    })
    .from(priceBookItems)
    .where(
      and(
        eq(priceBookItems.organizationId, orgId),
        or(eq(priceBookItems.stockTracked, true), inArray(priceBookItems.id, moved)),
      ),
    )
    .orderBy(asc(priceBookItems.name));
}

export interface LocationStockRow {
  priceBookItemId: string;
  name: string;
  sku: string | null;
  unitCostCents: number | null;
  quantity: number;
}

/** What is in one place, for that place's page. */
export async function listStockAtLocation(db: Db, orgId: string, stockLocationId: string): Promise<LocationStockRow[]> {
  const rows = await db
    .select({
      priceBookItemId: stockMovements.priceBookItemId,
      name: priceBookItems.name,
      sku: priceBookItems.sku,
      unitCostCents: priceBookItems.unitCostCents,
      quantity: sql<number>`sum(${stockMovements.quantity})`,
    })
    .from(stockMovements)
    .innerJoin(priceBookItems, eq(priceBookItems.id, stockMovements.priceBookItemId))
    .where(and(eq(stockMovements.organizationId, orgId), eq(stockMovements.stockLocationId, stockLocationId)))
    .groupBy(stockMovements.priceBookItemId, priceBookItems.name, priceBookItems.sku, priceBookItems.unitCostCents)
    .orderBy(asc(priceBookItems.name));
  return rows.map((row) => ({ ...row, quantity: round(Number(row.quantity)) }));
}

export interface MovementRow {
  id: string;
  quantity: number;
  reason: StockMoveReason;
  unitCostCents: number | null;
  note: string;
  createdAt: Date;
  stockLocationName: string;
  itemName: string;
  byName: string | null;
  visitPartId: string | null;
}

/** One item's history, newest first. */
export async function listMovements(db: Db, orgId: string, priceBookItemId: string, limit = 100): Promise<MovementRow[]> {
  return db
    .select({
      id: stockMovements.id,
      quantity: stockMovements.quantity,
      reason: stockMovements.reason,
      unitCostCents: stockMovements.unitCostCents,
      note: stockMovements.note,
      createdAt: stockMovements.createdAt,
      stockLocationName: stockLocations.name,
      itemName: priceBookItems.name,
      byName: users.name,
      visitPartId: stockMovements.visitPartId,
    })
    .from(stockMovements)
    .innerJoin(stockLocations, eq(stockLocations.id, stockMovements.stockLocationId))
    .innerJoin(priceBookItems, eq(priceBookItems.id, stockMovements.priceBookItemId))
    .leftJoin(users, eq(users.id, stockMovements.createdByUserId))
    .where(and(eq(stockMovements.organizationId, orgId), eq(stockMovements.priceBookItemId, priceBookItemId)))
    .orderBy(desc(stockMovements.createdAt))
    .limit(limit);
}

export interface ItemStock {
  id: string;
  name: string;
  sku: string | null;
  unitCostCents: number | null;
  stockTracked: boolean;
  balances: { stockLocationId: string; stockLocationName: string; kind: StockLocationKind; quantity: number }[];
}

export async function getItemStock(db: Db, orgId: string, priceBookItemId: string): Promise<ItemStock | null> {
  const [item] = await db
    .select({
      id: priceBookItems.id,
      name: priceBookItems.name,
      sku: priceBookItems.sku,
      unitCostCents: priceBookItems.unitCostCents,
      stockTracked: priceBookItems.stockTracked,
    })
    .from(priceBookItems)
    .where(and(eq(priceBookItems.organizationId, orgId), eq(priceBookItems.id, priceBookItemId)))
    .limit(1);
  if (!item) return null;

  const rows = await db
    .select({
      stockLocationId: stockMovements.stockLocationId,
      stockLocationName: stockLocations.name,
      kind: stockLocations.kind,
      quantity: sql<number>`sum(${stockMovements.quantity})`,
    })
    .from(stockMovements)
    .innerJoin(stockLocations, eq(stockLocations.id, stockMovements.stockLocationId))
    .where(and(eq(stockMovements.organizationId, orgId), eq(stockMovements.priceBookItemId, priceBookItemId)))
    .groupBy(stockMovements.stockLocationId, stockLocations.name, stockLocations.kind)
    .orderBy(asc(stockLocations.name));

  return { ...item, balances: rows.map((row) => ({ ...row, quantity: round(Number(row.quantity)) })) };
}

/** Parts you keep stock of, for the pickers on the adjust and transfer forms. */
export async function listStockedItems(db: Db, orgId: string) {
  return db
    .select({
      id: priceBookItems.id,
      name: priceBookItems.name,
      sku: priceBookItems.sku,
      unitCostCents: priceBookItems.unitCostCents,
    })
    .from(priceBookItems)
    .where(and(eq(priceBookItems.organizationId, orgId), eq(priceBookItems.stockTracked, true)))
    .orderBy(asc(priceBookItems.name));
}

/** Used by the draw-down path to decide whether a logged part moves stock at all. */
export async function stockedItem(db: Db, orgId: string, priceBookItemId: string) {
  const [row] = await db
    .select({ id: priceBookItems.id, unitCostCents: priceBookItems.unitCostCents })
    .from(priceBookItems)
    .where(
      and(
        eq(priceBookItems.organizationId, orgId),
        eq(priceBookItems.id, priceBookItemId),
        eq(priceBookItems.stockTracked, true),
      ),
    )
    .limit(1);
  return row ?? null;
}
