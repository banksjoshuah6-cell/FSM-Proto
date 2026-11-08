import "server-only";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { schema, type Db } from "@/db";

// Reads shared by the office app that are not specific to one feature.
//
// This file used to mix these with the buy-side portfolio and vendor-record
// queries, destructuring their tables at module scope — so deleting those
// tables would have broken Settings and the Audit Log too, which have nothing
// to do with them.

const { assets, locations, users, priceBookItems } = schema;

export type AssetRow = typeof assets.$inferSelect;
export type LocationRow = typeof locations.$inferSelect;
export type PriceBookRow = typeof priceBookItems.$inferSelect;

export async function listLocations(db: Db, orgId: string): Promise<LocationRow[]> {
  return db.select().from(locations).where(eq(locations.organizationId, orgId)).orderBy(asc(locations.name));
}

export async function listPriceBook(db: Db, orgId: string): Promise<PriceBookRow[]> {
  return db
    .select()
    .from(priceBookItems)
    .where(eq(priceBookItems.organizationId, orgId))
    .orderBy(asc(priceBookItems.kind), asc(priceBookItems.name));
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

/** Equipment for a picker: the name plus where it is, so two "Freezer 1"s can be told apart. */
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
