import "server-only";
import { and, asc, count, desc, eq, isNull, or, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";

// Read-side queries for field service work. Same rules as src/lib/queries.ts:
// every function takes the organization ID from the signed-in user's context and
// filters on it, and none of them check permissions — call them only after
// requireOfficeUser()/authorize().

const { customers, locations, assets, trades, technicians, technicianTrades, users, memberships, workOrders, visits } = schema;

export type CustomerRow = typeof customers.$inferSelect;
export type LocationRow = typeof locations.$inferSelect;
export type TradeRow = typeof trades.$inferSelect;
export type TechnicianRow = typeof technicians.$inferSelect;

export interface CustomerSummary extends CustomerRow {
  siteCount: number;
  assetCount: number;
}

/** Every customer with how much equipment sits behind it. */
export async function listCustomers(db: Db, orgId: string): Promise<CustomerSummary[]> {
  const rows = await db
    .select({
      customer: customers,
      siteCount: sql<number>`count(distinct ${locations.id})::int`,
      assetCount: sql<number>`count(distinct ${assets.id})::int`,
    })
    .from(customers)
    .leftJoin(locations, eq(locations.customerId, customers.id))
    .leftJoin(assets, and(eq(assets.locationId, locations.id), isNull(assets.archivedAt)))
    .where(eq(customers.organizationId, orgId))
    .groupBy(customers.id)
    .orderBy(asc(customers.name));
  return rows.map((r) => ({ ...r.customer, siteCount: r.siteCount, assetCount: r.assetCount }));
}

export async function getCustomer(db: Db, orgId: string, customerId: string): Promise<CustomerRow | null> {
  const [row] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.organizationId, orgId), eq(customers.id, customerId)))
    .limit(1);
  return row ?? null;
}

export interface CustomerSite extends LocationRow {
  assetCount: number;
}

/** The sites belonging to one customer, with their active asset counts. */
export async function listCustomerSites(db: Db, orgId: string, customerId: string): Promise<CustomerSite[]> {
  const rows = await db
    .select({ location: locations, assetCount: sql<number>`count(${assets.id})::int` })
    .from(locations)
    .leftJoin(assets, and(eq(assets.locationId, locations.id), isNull(assets.archivedAt)))
    .where(and(eq(locations.organizationId, orgId), eq(locations.customerId, customerId)))
    .groupBy(locations.id)
    .orderBy(asc(locations.name));
  return rows.map((r) => ({ ...r.location, assetCount: r.assetCount }));
}

export interface SiteOption {
  id: string;
  name: string;
  customerId: string | null;
  customerName: string | null;
}

/**
 * Every site still worth offering, labelled with its customer, for pickers
 * that span customers. An archived customer's sites are left out — nobody
 * should be booking work for a company that has been closed off — while
 * in-house sites, which have no customer to archive, always appear.
 */
export async function listSiteOptions(db: Db, orgId: string): Promise<SiteOption[]> {
  return db
    .select({
      id: locations.id,
      name: locations.name,
      customerId: locations.customerId,
      customerName: customers.name,
    })
    .from(locations)
    .leftJoin(customers, eq(customers.id, locations.customerId))
    .where(and(eq(locations.organizationId, orgId), or(isNull(locations.customerId), isNull(customers.archivedAt))))
    .orderBy(asc(customers.name), asc(locations.name));
}

/**
 * Sites as a flat picker list, each labelled with its customer so that two
 * customers' "Main Street" sites are told apart. In-house sites keep a bare name.
 */
export async function listSitePickerOptions(db: Db, orgId: string): Promise<{ id: string; name: string }[]> {
  const options = await listSiteOptions(db, orgId);
  return options.map((o) => ({ id: o.id, name: o.customerName ? `${o.customerName} — ${o.name}` : o.name }));
}

export interface SiteWithCustomer extends LocationRow {
  customerName: string | null;
}

/** Every site with the customer it belongs to, for management screens. */
export async function listSitesWithCustomer(db: Db, orgId: string): Promise<SiteWithCustomer[]> {
  const rows = await db
    .select({ location: locations, customerName: customers.name })
    .from(locations)
    .leftJoin(customers, eq(customers.id, locations.customerId))
    .where(eq(locations.organizationId, orgId))
    .orderBy(asc(customers.name), asc(locations.name));
  return rows.map((r) => ({ ...r.location, customerName: r.customerName }));
}

/** How many sites and active assets exist with no customer: the in-house estate. */
export async function countInHouseSites(db: Db, orgId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(locations)
    .where(and(eq(locations.organizationId, orgId), isNull(locations.customerId)));
  return row.n;
}

// --- trades and technicians -------------------------------------------------

export async function listTrades(db: Db, orgId: string): Promise<TradeRow[]> {
  return db
    .select()
    .from(trades)
    .where(eq(trades.organizationId, orgId))
    .orderBy(asc(trades.sortOrder), asc(trades.name));
}

export interface TechnicianTrade {
  tradeId: string;
  name: string;
  code: string;
  level: number;
}

export interface TechnicianDetail extends TechnicianRow {
  userName: string | null;
  userEmail: string | null;
  homeBaseName: string | null;
  trades: TechnicianTrade[];
}

/**
 * The roster, each technician with the trades they are qualified in. Two queries
 * rather than one join, so a technician with three trades is not returned three
 * times and then de-duplicated.
 */
export async function listTechnicians(db: Db, orgId: string): Promise<TechnicianDetail[]> {
  const [rows, skills] = await Promise.all([
    db
      .select({
        technician: technicians,
        userName: users.name,
        userEmail: users.email,
        homeBaseName: locations.name,
      })
      .from(technicians)
      .leftJoin(users, eq(users.id, technicians.userId))
      .leftJoin(locations, eq(locations.id, technicians.homeBaseLocationId))
      .where(eq(technicians.organizationId, orgId))
      .orderBy(asc(technicians.sortOrder), asc(technicians.displayName)),
    db
      .select({
        technicianId: technicianTrades.technicianId,
        tradeId: trades.id,
        name: trades.name,
        code: trades.code,
        level: technicianTrades.level,
      })
      .from(technicianTrades)
      .innerJoin(trades, eq(trades.id, technicianTrades.tradeId))
      .where(eq(technicianTrades.organizationId, orgId))
      .orderBy(asc(trades.sortOrder), asc(trades.name)),
  ]);

  const byTechnician = new Map<string, TechnicianTrade[]>();
  for (const s of skills) {
    const list = byTechnician.get(s.technicianId);
    const entry = { tradeId: s.tradeId, name: s.name, code: s.code, level: s.level };
    if (list) list.push(entry);
    else byTechnician.set(s.technicianId, [entry]);
  }

  return rows.map((r) => ({
    ...r.technician,
    userName: r.userName,
    userEmail: r.userEmail,
    homeBaseName: r.homeBaseName,
    trades: byTechnician.get(r.technician.id) ?? [],
  }));
}

export async function getTechnician(db: Db, orgId: string, technicianId: string): Promise<TechnicianDetail | null> {
  const all = await listTechnicians(db, orgId);
  return all.find((t) => t.id === technicianId) ?? null;
}

export interface LinkableUser {
  userId: string;
  name: string;
  email: string;
  role: string;
}

/**
 * Team members who could be given a technician profile: everyone in the
 * organization who does not already have one. A technician profile without a
 * user is fine (a subcontractor dispatch schedules but who never signs in), but
 * one user cannot hold two profiles in the same organization.
 */
export async function listLinkableUsers(db: Db, orgId: string, includeUserId?: string | null): Promise<LinkableUser[]> {
  const [team, linked] = await Promise.all([
    db
      .select({ userId: users.id, name: users.name, email: users.email, role: memberships.role })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.organizationId, orgId))
      .orderBy(asc(users.name)),
    db
      .select({ userId: technicians.userId })
      .from(technicians)
      .where(eq(technicians.organizationId, orgId)),
  ]);
  const taken = new Set(linked.map((l) => l.userId).filter((id): id is string => id !== null));
  return team.filter((t) => !taken.has(t.userId) || t.userId === includeUserId);
}

/** Active equipment with the site it sits at, so a picker can narrow by site. */
export async function listAssetChoices(
  db: Db,
  orgId: string,
): Promise<{ id: string; name: string; locationId: string | null; category: string }[]> {
  return db
    .select({ id: assets.id, name: assets.name, locationId: assets.locationId, category: assets.category })
    .from(assets)
    .where(and(eq(assets.organizationId, orgId), isNull(assets.archivedAt)))
    .orderBy(asc(assets.name));
}

// --- work orders and visits -------------------------------------------------

export type WorkOrderRow = typeof workOrders.$inferSelect;
export type VisitRow = typeof visits.$inferSelect;

export interface WorkOrderSummary extends WorkOrderRow {
  customerName: string | null;
  siteName: string | null;
  assetName: string | null;
  tradeName: string | null;
  tradeCode: string | null;
  visitCount: number;
  nextVisitDate: string | null;
}

/** The work order list: one row per work order, with its context resolved. */
export async function listWorkOrders(db: Db, orgId: string): Promise<WorkOrderSummary[]> {
  const [rows, visitRows] = await Promise.all([
    db
      .select({
        workOrder: workOrders,
        customerName: customers.name,
        siteName: locations.name,
        assetName: assets.name,
        tradeName: trades.name,
        tradeCode: trades.code,
      })
      .from(workOrders)
      .leftJoin(customers, eq(customers.id, workOrders.customerId))
      .leftJoin(locations, eq(locations.id, workOrders.locationId))
      .leftJoin(assets, eq(assets.id, workOrders.assetId))
      .leftJoin(trades, eq(trades.id, workOrders.tradeId))
      .where(eq(workOrders.organizationId, orgId))
      .orderBy(desc(workOrders.createdAt)),
    db
      .select({
        workOrderId: visits.workOrderId,
        scheduledDate: visits.scheduledDate,
        status: visits.status,
      })
      .from(visits)
      .where(eq(visits.organizationId, orgId)),
  ]);

  const byWorkOrder = new Map<string, { count: number; nextDate: string | null }>();
  for (const v of visitRows) {
    const entry = byWorkOrder.get(v.workOrderId) ?? { count: 0, nextDate: null };
    entry.count++;
    // The soonest date among visits that have not finished.
    if (v.scheduledDate && v.status !== "completed" && v.status !== "cancelled") {
      entry.nextDate = entry.nextDate && entry.nextDate < v.scheduledDate ? entry.nextDate : v.scheduledDate;
    }
    byWorkOrder.set(v.workOrderId, entry);
  }

  return rows.map((r) => {
    const counts = byWorkOrder.get(r.workOrder.id);
    return {
      ...r.workOrder,
      customerName: r.customerName,
      siteName: r.siteName,
      assetName: r.assetName,
      tradeName: r.tradeName,
      tradeCode: r.tradeCode,
      visitCount: counts?.count ?? 0,
      nextVisitDate: counts?.nextDate ?? null,
    };
  });
}

export interface VisitWithTechnician extends VisitRow {
  technicianName: string | null;
}

export interface WorkOrderDetail extends WorkOrderSummary {
  siteAddress: string | null;
  siteContactName: string | null;
  siteContactPhone: string | null;
  siteAccessNotes: string | null;
  assetCategory: string | null;
  assetManufacturer: string | null;
  assetModel: string | null;
  assetSerial: string | null;
  createdByName: string | null;
  visits: VisitWithTechnician[];
}

export async function getWorkOrder(db: Db, orgId: string, workOrderId: string): Promise<WorkOrderDetail | null> {
  const [row] = await db
    .select({
      workOrder: workOrders,
      customerName: customers.name,
      siteName: locations.name,
      siteAddress: locations.address,
      siteContactName: locations.contactName,
      siteContactPhone: locations.contactPhone,
      siteAccessNotes: locations.accessNotes,
      assetName: assets.name,
      assetCategory: assets.category,
      assetManufacturer: assets.manufacturer,
      assetModel: assets.model,
      assetSerial: assets.serial,
      tradeName: trades.name,
      tradeCode: trades.code,
      createdByName: users.name,
    })
    .from(workOrders)
    .leftJoin(customers, eq(customers.id, workOrders.customerId))
    .leftJoin(locations, eq(locations.id, workOrders.locationId))
    .leftJoin(assets, eq(assets.id, workOrders.assetId))
    .leftJoin(trades, eq(trades.id, workOrders.tradeId))
    .leftJoin(users, eq(users.id, workOrders.createdByUserId))
    .where(and(eq(workOrders.organizationId, orgId), eq(workOrders.id, workOrderId)))
    .limit(1);
  if (!row) return null;

  const visitRows = await db
    .select({ visit: visits, technicianName: technicians.displayName })
    .from(visits)
    .leftJoin(technicians, eq(technicians.id, visits.technicianId))
    .where(and(eq(visits.organizationId, orgId), eq(visits.workOrderId, workOrderId)))
    .orderBy(asc(visits.seq));

  const list = visitRows.map((v) => ({ ...v.visit, technicianName: v.technicianName }));
  return {
    ...row.workOrder,
    customerName: row.customerName,
    siteName: row.siteName,
    siteAddress: row.siteAddress,
    siteContactName: row.siteContactName,
    siteContactPhone: row.siteContactPhone,
    siteAccessNotes: row.siteAccessNotes,
    assetName: row.assetName,
    assetCategory: row.assetCategory,
    assetManufacturer: row.assetManufacturer,
    assetModel: row.assetModel,
    assetSerial: row.assetSerial,
    tradeName: row.tradeName,
    tradeCode: row.tradeCode,
    createdByName: row.createdByName,
    visitCount: list.length,
    nextVisitDate: list.find((v) => v.scheduledDate && v.status !== "completed" && v.status !== "cancelled")?.scheduledDate ?? null,
    visits: list,
  };
}

/** The visit statuses a work order's roll-up is computed from. */
export async function visitsForRollup(db: Db, orgId: string, workOrderId: string) {
  return db
    .select({ status: visits.status, outcome: visits.outcome })
    .from(visits)
    .where(and(eq(visits.organizationId, orgId), eq(visits.workOrderId, workOrderId)));
}

// --- sales orders and deficiencies ------------------------------------------

const { salesOrders, salesOrderLines, deficiencies, visits: visitsTable } = schema;

export type SalesOrderRow = typeof salesOrders.$inferSelect;
export type SalesOrderLineRow = typeof salesOrderLines.$inferSelect;

export interface SalesOrderSummary extends SalesOrderRow {
  customerName: string | null;
  workOrderNumber: string;
  workOrderTitle: string;
  siteName: string | null;
  nteCents: number | null;
  lineCount: number;
  totalCents: number;
  /** Lines the office still has to put a price on. */
  unpricedCount: number;
}

/** Sales orders with their totals, for the list the office works through. */
export async function listSalesOrders(db: Db, orgId: string): Promise<SalesOrderSummary[]> {
  const [rows, lines] = await Promise.all([
    db
      .select({
        order: salesOrders,
        customerName: customers.name,
        workOrderNumber: workOrders.number,
        workOrderTitle: workOrders.title,
        siteName: locations.name,
        nteCents: workOrders.nteCents,
      })
      .from(salesOrders)
      .innerJoin(workOrders, eq(workOrders.id, salesOrders.workOrderId))
      .leftJoin(customers, eq(customers.id, salesOrders.customerId))
      .leftJoin(locations, eq(locations.id, workOrders.locationId))
      .where(eq(salesOrders.organizationId, orgId))
      .orderBy(desc(salesOrders.createdAt)),
    db
      .select({
        salesOrderId: salesOrderLines.salesOrderId,
        quantity: salesOrderLines.quantity,
        unitPriceCents: salesOrderLines.unitPriceCents,
      })
      .from(salesOrderLines)
      .where(eq(salesOrderLines.organizationId, orgId)),
  ]);

  const byOrder = new Map<string, { count: number; total: number; unpriced: number }>();
  for (const l of lines) {
    const entry = byOrder.get(l.salesOrderId) ?? { count: 0, total: 0, unpriced: 0 };
    entry.count++;
    entry.total += Math.round(l.quantity * l.unitPriceCents);
    if (l.unitPriceCents === 0) entry.unpriced++;
    byOrder.set(l.salesOrderId, entry);
  }

  return rows.map((r) => {
    const totals = byOrder.get(r.order.id);
    return {
      ...r.order,
      customerName: r.customerName,
      workOrderNumber: r.workOrderNumber,
      workOrderTitle: r.workOrderTitle,
      siteName: r.siteName,
      nteCents: r.nteCents,
      lineCount: totals?.count ?? 0,
      totalCents: totals?.total ?? 0,
      unpricedCount: totals?.unpriced ?? 0,
    };
  });
}

export interface SalesOrderDetail extends SalesOrderSummary {
  lines: (SalesOrderLineRow & { visitSeq: number | null })[];
}

export async function getSalesOrder(db: Db, orgId: string, salesOrderId: string): Promise<SalesOrderDetail | null> {
  const all = await listSalesOrders(db, orgId);
  const summary = all.find((o) => o.id === salesOrderId);
  if (!summary) return null;

  const lines = await db
    .select({ line: salesOrderLines, visitSeq: visitsTable.seq })
    .from(salesOrderLines)
    .leftJoin(visitsTable, eq(visitsTable.id, salesOrderLines.visitId))
    .where(and(eq(salesOrderLines.organizationId, orgId), eq(salesOrderLines.salesOrderId, salesOrderId)))
    .orderBy(asc(salesOrderLines.position));

  return { ...summary, lines: lines.map((l) => ({ ...l.line, visitSeq: l.visitSeq })) };
}

export type DeficiencyRow = typeof deficiencies.$inferSelect;

export interface DeficiencyDetail extends DeficiencyRow {
  customerName: string | null;
  siteName: string | null;
  assetName: string | null;
  workOrderNumber: string | null;
  reportedByName: string | null;
}

/** The triage queue: what technicians found and nobody has dealt with yet. */
export async function listDeficiencies(db: Db, orgId: string): Promise<DeficiencyDetail[]> {
  const rows = await db
    .select({
      deficiency: deficiencies,
      customerName: customers.name,
      siteName: locations.name,
      assetName: assets.name,
      workOrderNumber: workOrders.number,
      reportedByName: users.name,
    })
    .from(deficiencies)
    .leftJoin(customers, eq(customers.id, deficiencies.customerId))
    .leftJoin(locations, eq(locations.id, deficiencies.locationId))
    .leftJoin(assets, eq(assets.id, deficiencies.assetId))
    .leftJoin(workOrders, eq(workOrders.id, deficiencies.workOrderId))
    .leftJoin(users, eq(users.id, deficiencies.reportedByUserId))
    .where(eq(deficiencies.organizationId, orgId))
    .orderBy(desc(deficiencies.reportedAt));

  return rows.map((r) => ({
    ...r.deficiency,
    customerName: r.customerName,
    siteName: r.siteName,
    assetName: r.assetName,
    workOrderNumber: r.workOrderNumber,
    reportedByName: r.reportedByName,
  }));
}

export async function countOpenDeficiencies(db: Db, orgId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(deficiencies)
    .where(and(eq(deficiencies.organizationId, orgId), eq(deficiencies.status, "open")));
  return row.n;
}
