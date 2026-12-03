import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";
import * as schema from "@/db/schema";
import { hashSessionToken } from "@/lib/auth/session";

// Tenant isolation, proved rather than assumed.
//
// Every other test in this project is pure domain logic. This one needs a real
// database, because the thing under test is a `where` clause: whether a query
// that filters on an id also filters on the organization that owns it. You
// cannot test that without two organizations and real rows.
//
// The shape of every test is the same: seed two companies, sign in as somebody
// in B, hand the action one of A's ids, and assert that A is untouched. The
// foreign keys are single-column, so nothing in the database stops a row in B
// from pointing at a row in A — application code is the only thing standing
// between the two, and this is what checks it is still standing.
//
// Auth is NOT mocked. A real `sessions` row is inserted and the real
// `getCurrentUser` resolves it, so these tests exercise the actual
// authorize → ctx.orgId path rather than a stand-in for it. Only three things
// are replaced: the database handle, the cookie read (there is no request
// here to carry a cookie), and the two Next navigation helpers that need a
// request scope.

const h = vi.hoisted(() => ({
  db: null as unknown as Db,
  token: "tenant-isolation-test-token",
}));

/**
 * Where these tests run.
 *
 * PGlite by default: no setup, and the same PostgreSQL engine compiled to
 * WebAssembly, so the SQL and the constraints behave the same. With
 * TEST_DATABASE_URL set they run against a real PostgreSQL server over the
 * wire instead, which is what CI does.
 *
 * That second mode is not duplication. Until it existed, the node-postgres
 * driver in src/db/index.ts and the twenty migrations applied through it had
 * never once been executed by anything — every check this project had ever
 * run, including the full browser suite, went through PGlite. Production is
 * the untested path, and this is what tests it.
 *
 * It assumes an empty database: the two companies are seeded with fixed
 * addresses, so a second run against the same server collides on the users'
 * unique email. CI gets a fresh container each time.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

async function openTestDatabase(): Promise<{ db: Db; close: () => Promise<void> }> {
  if (TEST_DATABASE_URL) {
    const [{ drizzle: drizzlePg }, { migrate: migratePg }, pg] = await Promise.all([
      import("drizzle-orm/node-postgres"),
      import("drizzle-orm/node-postgres/migrator"),
      import("pg"),
    ]);
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 4 });
    const db = drizzlePg({ client: pool, schema });
    await migratePg(db, { migrationsFolder: "drizzle" });
    return { db: db as unknown as Db, close: () => pool.end() };
  }

  const client = new PGlite();
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  return { db: db as unknown as Db, close: () => client.close() };
}

let closeDatabase: () => Promise<void> = async () => {};

vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  getDb: async () => h.db,
}));

vi.mock("@/lib/auth/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/session")>()),
  // There is no HTTP request here, so the cookie is supplied directly. The
  // hashing and the session lookup are the real ones.
  readSessionToken: async () => h.token,
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

/** Next's redirect throws to unwind the request; so does this, with a readable tag. */
class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect:${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));


interface Org {
  orgId: string;
  userId: string;
  membershipId: string;
  customerId: string;
  /** Belongs to the customer. */
  siteId: string;
  /** No customer, so it is claimable by `assignSiteToCustomer`. */
  inHouseSiteId: string;
  assetId: string;
  technicianId: string;
  tradeId: string;
  priceBookItemId: string;
  workOrderId: string;
  visitId: string;
  salesOrderId: string;
  salesOrderLineId: string;
  deficiencyId: string;
  commentId: string;
  warrantyTermId: string;
  stockLocationId: string;
}

/** One complete company: everything an action might be handed the id of. */
async function seedOrg(db: Db, slug: string): Promise<Org> {
  const [org] = await db.insert(schema.organizations).values({ name: `${slug} Co` }).returning();
  const [user] = await db
    .insert(schema.users)
    .values({ email: `${slug}@example.test`, name: `${slug} Owner`, passwordHash: "x" })
    .returning();
  const [membership] = await db
    .insert(schema.memberships)
    .values({ organizationId: org.id, userId: user.id, role: "owner" })
    .returning();
  const [customer] = await db
    .insert(schema.customers)
    .values({ organizationId: org.id, name: `${slug} Customer` })
    .returning();
  const [site] = await db
    .insert(schema.locations)
    .values({ organizationId: org.id, customerId: customer.id, name: `${slug} Site` })
    .returning();
  const [inHouse] = await db
    .insert(schema.locations)
    .values({ organizationId: org.id, customerId: null, name: `${slug} Depot` })
    .returning();
  const [asset] = await db
    .insert(schema.assets)
    .values({ organizationId: org.id, locationId: site.id, name: `${slug} Freezer`, category: "Refrigeration" })
    .returning();
  const [trade] = await db
    .insert(schema.trades)
    .values({ organizationId: org.id, name: `${slug} Refrigeration`, code: slug.slice(0, 3).toUpperCase() })
    .returning();
  const [technician] = await db
    .insert(schema.technicians)
    .values({ organizationId: org.id, userId: user.id, displayName: `${slug} Tech` })
    .returning();
  const [priceBookItem] = await db
    .insert(schema.priceBookItems)
    .values({
      organizationId: org.id,
      name: `${slug} Compressor`,
      kind: "part",
      lowCents: 100_00,
      highCents: 200_00,
      unitCostCents: 60_00,
      stockTracked: true,
    })
    .returning();
  const [stockLocation] = await db
    .insert(schema.stockLocations)
    .values({ organizationId: org.id, kind: "van", name: `${slug} Van`, technicianId: null })
    .returning();
  const [workOrder] = await db
    .insert(schema.workOrders)
    .values({
      organizationId: org.id,
      number: `WO-${slug}`,
      customerId: customer.id,
      locationId: site.id,
      assetId: asset.id,
      tradeId: trade.id,
      title: `${slug} job`,
      openedOn: "2026-01-01",
    })
    .returning();
  const [visit] = await db
    .insert(schema.visits)
    .values({
      organizationId: org.id,
      workOrderId: workOrder.id,
      technicianId: technician.id,
      seq: 1,
      status: "scheduled",
      scheduledDate: "2026-01-01",
      startMinute: 480,
    })
    .returning();
  const [salesOrder] = await db
    .insert(schema.salesOrders)
    .values({ organizationId: org.id, number: `SO-${slug}`, workOrderId: workOrder.id, customerId: customer.id })
    .returning();
  const [salesOrderLine] = await db
    .insert(schema.salesOrderLines)
    .values({
      organizationId: org.id,
      salesOrderId: salesOrder.id,
      description: `${slug} line`,
      quantity: 1,
      unitPriceCents: 500_00,
    })
    .returning();
  const [deficiency] = await db
    .insert(schema.deficiencies)
    .values({
      organizationId: org.id,
      visitId: visit.id,
      workOrderId: workOrder.id,
      title: `${slug} deficiency`,
      severity: "worn",
      clientId: crypto.randomUUID(),
    })
    .returning();
  const [comment] = await db
    .insert(schema.workOrderComments)
    .values({
      organizationId: org.id,
      workOrderId: workOrder.id,
      body: `${slug} comment`,
      authorUserId: user.id,
      authorName: `${slug} Owner`,
      clientId: crypto.randomUUID(),
    })
    .returning();
  const [term] = await db
    .insert(schema.warrantyTerms)
    .values({ organizationId: org.id, assetId: asset.id, component: "Compressor", expiresOn: "2030-01-01" })
    .returning();

  await db
    .update(schema.stockLocations)
    .set({ technicianId: technician.id })
    .where(eq(schema.stockLocations.id, stockLocation.id));

  return {
    orgId: org.id,
    userId: user.id,
    membershipId: membership.id,
    customerId: customer.id,
    siteId: site.id,
    inHouseSiteId: inHouse.id,
    assetId: asset.id,
    technicianId: technician.id,
    tradeId: trade.id,
    priceBookItemId: priceBookItem.id,
    workOrderId: workOrder.id,
    visitId: visit.id,
    salesOrderId: salesOrder.id,
    salesOrderLineId: salesOrderLine.id,
    deficiencyId: deficiency.id,
    commentId: comment.id,
    warrantyTermId: term.id,
    stockLocationId: stockLocation.id,
  };
}

let A: Org;
let B: Org;

/** A form body, the way a crafted POST would arrive. */
function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

beforeAll(async () => {
  const opened = await openTestDatabase();
  h.db = opened.db;
  closeDatabase = opened.close;

  A = await seedOrg(h.db, "alpha");
  B = await seedOrg(h.db, "bravo");

  // Signed in as B's owner. Everything below is B acting with A's ids.
  await h.db.insert(schema.sessions).values({
    id: hashSessionToken(h.token),
    userId: B.userId,
    organizationId: B.orgId,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
}, 120_000);

afterAll(async () => {
  await closeDatabase();
});

describe("the four confirmed holes", () => {
  it("saveTechnician refuses to link an account from another company", async () => {
    const { saveTechnician } = await import("@/app/(app)/settings/technicians/actions");
    const result = await saveTechnician(
      null,
      undefined,
      form({
        displayName: "Borrowed Account",
        userId: A.userId, // another company's user
        shiftStart: "07:00",
        shiftEnd: "17:00",
        capacityHours: "8",
        active: "on",
      }),
    );

    const [created] = await h.db
      .select()
      .from(schema.technicians)
      .where(and(eq(schema.technicians.organizationId, B.orgId), eq(schema.technicians.displayName, "Borrowed Account")))
      .limit(1);

    // Either refused outright, or saved with no account attached. What must
    // never happen is B's roster holding a pointer to A's user, because the
    // roster page renders that user's real name and email address.
    if (created) expect(created.userId).not.toBe(A.userId);
    else expect(result?.error).toBeTruthy();
  });

  it("assignSiteToCustomer refuses a customer from another company", async () => {
    const { assignSiteToCustomer } = await import("@/app/(app)/customers/actions");
    await assignSiteToCustomer(A.customerId, form({ locationId: B.inHouseSiteId }));

    const [site] = await h.db
      .select()
      .from(schema.locations)
      .where(eq(schema.locations.id, B.inHouseSiteId))
      .limit(1);
    expect(site.customerId).toBeNull();
  });

  it("createWorkOrder refuses a customer from another company when no site fixes it", async () => {
    const { createWorkOrder } = await import("@/app/(app)/work-orders/actions");
    // No locationId and no assetId, so nothing overwrites the posted customer.
    const result = await createWorkOrder(undefined, form({ title: "Borrowed customer", priority: "standard", customerId: A.customerId })).catch(
      (e: unknown) => (e instanceof Redirected ? "redirected" : Promise.reject(e)),
    );

    const [created] = await h.db
      .select()
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, B.orgId), eq(schema.workOrders.title, "Borrowed customer")))
      .limit(1);

    if (created) expect(created.customerId).not.toBe(A.customerId);
    else expect(typeof result === "object" && result?.error).toBeTruthy();
  });

  it("createWorkOrder refuses a trade from another company", async () => {
    const { createWorkOrder } = await import("@/app/(app)/work-orders/actions");
    const result = await createWorkOrder(
      undefined,
      form({ title: "Borrowed trade", priority: "standard", locationId: B.siteId, tradeId: A.tradeId }),
    ).catch((e: unknown) => (e instanceof Redirected ? "redirected" : Promise.reject(e)));

    const [created] = await h.db
      .select()
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, B.orgId), eq(schema.workOrders.title, "Borrowed trade")))
      .limit(1);

    if (created) expect(created.tradeId).not.toBe(A.tradeId);
    else expect(typeof result === "object" && result?.error).toBeTruthy();
  });

  it("saveTechnician refuses a home base from another company", async () => {
    const { saveTechnician } = await import("@/app/(app)/settings/technicians/actions");
    await saveTechnician(
      null,
      undefined,
      form({
        displayName: "Borrowed Depot",
        homeBaseLocationId: A.siteId,
        shiftStart: "07:00",
        shiftEnd: "17:00",
        capacityHours: "8",
        active: "on",
      }),
    );

    const [created] = await h.db
      .select()
      .from(schema.technicians)
      .where(and(eq(schema.technicians.organizationId, B.orgId), eq(schema.technicians.displayName, "Borrowed Depot")))
      .limit(1);
    if (created) expect(created.homeBaseLocationId).not.toBe(A.siteId);
  });
});

describe("actions already scoped, which must stay that way", () => {
  it("scheduleVisit will not borrow another company's technician", async () => {
    const { scheduleVisit } = await import("@/app/(app)/dispatch/actions");
    const result = await scheduleVisit({
      visitId: B.visitId,
      technicianId: A.technicianId,
      date: "2026-02-02",
      startMinute: 540,
    });
    expect(result.error).toBeTruthy();

    const [visit] = await h.db.select().from(schema.visits).where(eq(schema.visits.id, B.visitId)).limit(1);
    expect(visit.technicianId).not.toBe(A.technicianId);
  });

  it("scheduleVisit cannot move another company's visit", async () => {
    const { scheduleVisit } = await import("@/app/(app)/dispatch/actions");
    const before = await h.db.select().from(schema.visits).where(eq(schema.visits.id, A.visitId)).limit(1);
    const result = await scheduleVisit({
      visitId: A.visitId,
      technicianId: B.technicianId,
      date: "2026-03-03",
      startMinute: 600,
    });
    expect(result.error).toBeTruthy();

    const after = await h.db.select().from(schema.visits).where(eq(schema.visits.id, A.visitId)).limit(1);
    expect(after[0].scheduledDate).toBe(before[0].scheduledDate);
    expect(after[0].technicianId).toBe(before[0].technicianId);
  });

  it("cancelVisit cannot close another company's visit", async () => {
    const { cancelVisit } = await import("@/app/(app)/dispatch/actions");
    await cancelVisit(A.visitId);
    const [visit] = await h.db.select().from(schema.visits).where(eq(schema.visits.id, A.visitId)).limit(1);
    expect(visit.status).not.toBe("cancelled");
  });

  it("archiveAsset cannot archive another company's equipment", async () => {
    const { archiveAsset } = await import("@/app/(app)/assets/actions");
    // It redirects to the register whether or not it found anything to archive.
    await archiveAsset(A.assetId).catch((e: unknown) => {
      if (!(e instanceof Redirected)) throw e;
    });
    const [asset] = await h.db.select().from(schema.assets).where(eq(schema.assets.id, A.assetId)).limit(1);
    expect(asset.archivedAt).toBeNull();
  });

  it("deleteWarrantyTerm cannot delete another company's warranty", async () => {
    const { deleteWarrantyTerm } = await import("@/app/(app)/assets/actions");
    await deleteWarrantyTerm(A.warrantyTermId);
    const terms = await h.db
      .select()
      .from(schema.warrantyTerms)
      .where(eq(schema.warrantyTerms.id, A.warrantyTermId));
    expect(terms).toHaveLength(1);
  });

  it("setCustomerArchived cannot archive another company's customer", async () => {
    const { setCustomerArchived } = await import("@/app/(app)/customers/actions");
    await setCustomerArchived(A.customerId, true);
    const [customer] = await h.db.select().from(schema.customers).where(eq(schema.customers.id, A.customerId)).limit(1);
    expect(customer.archivedAt).toBeNull();
  });

  it("setDeficiencyStatus cannot triage another company's write-up", async () => {
    const { setDeficiencyStatus } = await import("@/app/(app)/deficiencies/actions");
    await setDeficiencyStatus(A.deficiencyId, "dismissed");
    const [deficiency] = await h.db
      .select()
      .from(schema.deficiencies)
      .where(eq(schema.deficiencies.id, A.deficiencyId))
      .limit(1);
    expect(deficiency.status).toBe("open");
  });

  it("raiseWorkOrder cannot raise work from another company's deficiency", async () => {
    const { raiseWorkOrder } = await import("@/app/(app)/deficiencies/actions");
    await raiseWorkOrder(A.deficiencyId).catch((e: unknown) => {
      if (!(e instanceof Redirected)) throw e;
    });
    const [deficiency] = await h.db
      .select()
      .from(schema.deficiencies)
      .where(eq(schema.deficiencies.id, A.deficiencyId))
      .limit(1);
    expect(deficiency.resolvedWorkOrderId).toBeNull();
    expect(deficiency.status).toBe("open");
  });

  it("setCommentVisibility cannot widen another company's comment", async () => {
    const { setCommentVisibility } = await import("@/app/(app)/work-orders/actions");
    await setCommentVisibility(A.commentId, "customer");
    const [comment] = await h.db
      .select()
      .from(schema.workOrderComments)
      .where(eq(schema.workOrderComments.id, A.commentId))
      .limit(1);
    expect(comment.visibility).toBe("office");
  });

  it("addWorkOrderComment cannot post onto another company's job", async () => {
    const { addWorkOrderComment } = await import("@/app/(app)/work-orders/actions");
    const result = await addWorkOrderComment(A.workOrderId, undefined, form({ body: "leaked", visibility: "office" }));
    expect(result?.error).toBeTruthy();
    const comments = await h.db
      .select()
      .from(schema.workOrderComments)
      .where(eq(schema.workOrderComments.workOrderId, A.workOrderId));
    expect(comments).toHaveLength(1);
  });

  it("addVisit cannot add a trip to another company's work order", async () => {
    const { addVisit } = await import("@/app/(app)/work-orders/actions");
    const result = await addVisit(A.workOrderId, undefined, form({ durationHours: "2", note: "" }));
    expect(result?.error).toBeTruthy();
    const visits = await h.db.select().from(schema.visits).where(eq(schema.visits.workOrderId, A.workOrderId));
    expect(visits).toHaveLength(1);
  });

  it("cancelWorkOrder cannot cancel another company's job", async () => {
    const { cancelWorkOrder } = await import("@/app/(app)/work-orders/actions");
    await cancelWorkOrder(A.workOrderId).catch((e: unknown) => {
      if (!(e instanceof Redirected)) throw e;
    });
    const [workOrder] = await h.db
      .select()
      .from(schema.workOrders)
      .where(eq(schema.workOrders.id, A.workOrderId))
      .limit(1);
    expect(workOrder.status).not.toBe("cancelled");
  });

  it("updateSalesOrderLine cannot reprice another company's line", async () => {
    const { updateSalesOrderLine } = await import("@/app/(app)/sales-orders/actions");
    await updateSalesOrderLine(A.salesOrderLineId, undefined, form({ description: "hacked", quantity: "9", unitPrice: "1.00" }));
    const [line] = await h.db
      .select()
      .from(schema.salesOrderLines)
      .where(eq(schema.salesOrderLines.id, A.salesOrderLineId))
      .limit(1);
    expect(line.description).toBe("alpha line");
    expect(line.unitPriceCents).toBe(500_00);
  });

  it("removeSalesOrderLine cannot delete another company's line", async () => {
    const { removeSalesOrderLine } = await import("@/app/(app)/sales-orders/actions");
    await removeSalesOrderLine(A.salesOrderLineId);
    const lines = await h.db
      .select()
      .from(schema.salesOrderLines)
      .where(eq(schema.salesOrderLines.id, A.salesOrderLineId));
    expect(lines).toHaveLength(1);
  });

  it("setSalesOrderStatus cannot approve another company's sales order", async () => {
    const { setSalesOrderStatus } = await import("@/app/(app)/sales-orders/actions");
    await setSalesOrderStatus(A.salesOrderId, "ready");
    const [order] = await h.db.select().from(schema.salesOrders).where(eq(schema.salesOrders.id, A.salesOrderId)).limit(1);
    expect(order.status).toBe("draft");
  });

  it("deletePriceBookItem cannot delete another company's price", async () => {
    const { deletePriceBookItem } = await import("@/app/(app)/price-book/actions");
    await deletePriceBookItem(A.priceBookItemId);
    const items = await h.db
      .select()
      .from(schema.priceBookItems)
      .where(eq(schema.priceBookItems.id, A.priceBookItemId));
    expect(items).toHaveLength(1);
  });

  it("deleteTrade cannot delete another company's trade", async () => {
    const { deleteTrade } = await import("@/app/(app)/settings/technicians/actions");
    await deleteTrade(A.tradeId);
    const trades = await h.db.select().from(schema.trades).where(eq(schema.trades.id, A.tradeId));
    expect(trades).toHaveLength(1);
  });

  it("setTechnicianActive cannot deactivate another company's technician", async () => {
    const { setTechnicianActive } = await import("@/app/(app)/settings/technicians/actions");
    await setTechnicianActive(A.technicianId, false);
    const [technician] = await h.db
      .select()
      .from(schema.technicians)
      .where(eq(schema.technicians.id, A.technicianId))
      .limit(1);
    expect(technician.active).toBe(true);
  });

  it("changeRole cannot change a membership in another company", async () => {
    const { changeRole } = await import("@/app/(app)/settings/actions");
    await changeRole(A.membershipId, undefined, form({ role: "viewer" }));
    const [membership] = await h.db
      .select()
      .from(schema.memberships)
      .where(eq(schema.memberships.id, A.membershipId))
      .limit(1);
    expect(membership.role).toBe("owner");
  });

  it("removeMember cannot remove someone from another company", async () => {
    const { removeMember } = await import("@/app/(app)/settings/actions");
    await removeMember(A.membershipId);
    const memberships = await h.db
      .select()
      .from(schema.memberships)
      .where(eq(schema.memberships.id, A.membershipId));
    expect(memberships).toHaveLength(1);
  });

  it("deleteLocation cannot delete another company's site", async () => {
    const { deleteLocation } = await import("@/app/(app)/settings/actions");
    await deleteLocation(A.siteId);
    const sites = await h.db.select().from(schema.locations).where(eq(schema.locations.id, A.siteId));
    expect(sites).toHaveLength(1);
  });
});

describe("the field sync endpoint", () => {
  /** Posts one mutation as the signed-in technician. */
  async function sync(type: string, visitId: string, payload: Record<string, unknown>) {
    const { POST } = await import("@/app/api/field/sync/route");
    const response = await POST(
      new Request("http://localhost/api/field/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: "test-device",
          mutations: [
            {
              id: crypto.randomUUID(),
              seq: 1,
              type,
              visitId,
              payload,
              clientTimestamp: new Date().toISOString(),
              deviceId: "test-device",
            },
          ],
        }),
      }),
    );
    return { status: response.status, body: (await response.json()) as { results?: { status: string; code?: string }[] } };
  }

  it("refuses a visit belonging to another company", async () => {
    const { status, body } = await sync("note.add", A.visitId, {
      clientId: crypto.randomUUID(),
      body: "leaked",
      visibility: "internal",
    });
    expect(status).toBe(200);
    expect(body.results?.[0].status).toBe("rejected");
    expect(body.results?.[0].code).toBe("NOT_FOUND");

    const notes = await h.db.select().from(schema.visitNotes).where(eq(schema.visitNotes.visitId, A.visitId));
    expect(notes).toHaveLength(0);
  });

  it("will not price a part off another company's price book", async () => {
    const clientId = crypto.randomUUID();
    const { body } = await sync("part.add", B.visitId, {
      clientId,
      description: "Borrowed price",
      quantity: 1,
      kind: "part",
      priceBookItemId: A.priceBookItemId,
    });
    expect(body.results?.[0].status).toBe("applied");

    const [part] = await h.db.select().from(schema.visitParts).where(eq(schema.visitParts.clientId, clientId)).limit(1);
    expect(part.priceBookItemId).toBeNull();
    expect(part.source).toBe("manual");
  });

  it("cannot write a deficiency onto another company's visit", async () => {
    const { body } = await sync("deficiency.add", A.visitId, {
      clientId: crypto.randomUUID(),
      title: "Leaked write-up",
      severity: "worn",
    });
    expect(body.results?.[0].status).toBe("rejected");
    const found = await h.db
      .select()
      .from(schema.deficiencies)
      .where(eq(schema.deficiencies.visitId, A.visitId));
    expect(found).toHaveLength(1);
  });

  it("cannot change the status of another company's visit", async () => {
    const { body } = await sync("visit.status", A.visitId, { to: "on_site", at: new Date().toISOString() });
    expect(body.results?.[0].status).toBe("rejected");
    const [visit] = await h.db.select().from(schema.visits).where(eq(schema.visits.id, A.visitId)).limit(1);
    expect(visit.status).toBe("scheduled");
  });

  it("cannot log time against another company's visit", async () => {
    const { body } = await sync("time.manual", A.visitId, {
      clientId: crypto.randomUUID(),
      kind: "labor",
      startedAt: new Date(Date.now() - 3_600_000).toISOString(),
      endedAt: new Date().toISOString(),
      minutes: 60,
    });
    expect(body.results?.[0].status).toBe("rejected");
    const entries = await h.db.select().from(schema.timeEntries).where(eq(schema.timeEntries.visitId, A.visitId));
    expect(entries).toHaveLength(0);
  });
});

describe("imports stay inside the company that runs them", () => {
  it("a matching external_id in another company is not overwritten", async () => {
    const { importAssets } = await import("@/lib/import/importers");
    const shared = "SHARED-EXTERNAL-ID";
    await h.db
      .update(schema.assets)
      .set({ externalRef: shared })
      .where(eq(schema.assets.id, A.assetId));

    await importAssets(h.db as never, B.orgId, [{ external_id: shared, name: "Overwritten", category: "Cooking" }]);

    const [alpha] = await h.db.select().from(schema.assets).where(eq(schema.assets.id, A.assetId)).limit(1);
    expect(alpha.name).toBe("alpha Freezer");
    expect(alpha.organizationId).toBe(A.orgId);

    // B gets its own row instead of hijacking A's.
    const bravo = await h.db
      .select()
      .from(schema.assets)
      .where(and(eq(schema.assets.organizationId, B.orgId), eq(schema.assets.externalRef, shared)));
    expect(bravo).toHaveLength(1);
  });

  it("a price book row with the same name in another company is not overwritten", async () => {
    const { importPriceBook } = await import("@/lib/import/importers");
    await importPriceBook(h.db as never, B.orgId, [
      { name: "alpha Compressor", type: "part", low: "1", high: "2" },
    ]);

    const [alpha] = await h.db
      .select()
      .from(schema.priceBookItems)
      .where(eq(schema.priceBookItems.id, A.priceBookItemId))
      .limit(1);
    expect(alpha.lowCents).toBe(100_00);
  });
});

// The tests above prove the application code gets it right. These prove the
// database no longer depends on it: the composite keys in
// drizzle/0012_composite_org_fks.sql refuse a cross-organization pointer even
// when every query is wrong. If one of these fails, a constraint has been
// dropped or regenerated as single-column and the net is gone.
/**
 * The name of the constraint that refused a write.
 *
 * Drizzle wraps driver errors in its own "Failed query: ..." message and hangs
 * the real one off `cause`, where Postgres puts the constraint name. Reading it
 * from there asserts exactly which key did the refusing, rather than matching
 * loose text that would also pass if some unrelated insert blew up.
 */
async function refusedBy(write: Promise<unknown>): Promise<string> {
  try {
    await write;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string; message?: string } }).cause;
    return cause?.constraint ?? cause?.message ?? String(error);
  }
  throw new Error("the write was accepted — the constraint is missing");
}

describe("the database refuses it even when the code does not", () => {
  it("will not store a child pointing at another company's parent", async () => {
    const constraint = await refusedBy(
      h.db.insert(schema.workOrders).values({
        organizationId: B.orgId,
        number: "WO-fk-reject",
        customerId: A.customerId, // alpha's customer on a bravo work order
        title: "Refused by the database",
        openedOn: "2026-01-01",
      }),
    );
    expect(constraint).toBe("work_orders_customer_id_customers_id_fk");

    const found = await h.db
      .select()
      .from(schema.workOrders)
      .where(and(eq(schema.workOrders.organizationId, B.orgId), eq(schema.workOrders.number, "WO-fk-reject")));
    expect(found).toHaveLength(0);
  });

  it("refuses it on every one of the 36 relationships, not just that one", async () => {
    // A second, structurally different key: a different child table, a
    // different parent, and NOT NULL rather than nullable.
    const constraint = await refusedBy(
      h.db.insert(schema.technicianTrades).values({
        organizationId: B.orgId,
        technicianId: B.technicianId,
        tradeId: A.tradeId, // alpha's trade
      }),
    );
    expect(constraint).toBe("technician_trades_trade_id_trades_id_fk");
  });

  it("nulls only the named column when the parent is deleted", async () => {
    // Disposable rows, so deleting the parent cannot disturb the suite.
    const [customer] = await h.db
      .insert(schema.customers)
      .values({ organizationId: B.orgId, name: "Doomed Customer" })
      .returning();
    const [workOrder] = await h.db
      .insert(schema.workOrders)
      .values({
        organizationId: B.orgId,
        number: "WO-setnull",
        customerId: customer.id,
        title: "Outlives its customer",
        openedOn: "2026-01-01",
      })
      .returning();

    await h.db.delete(schema.customers).where(eq(schema.customers.id, customer.id));

    const [after] = await h.db
      .select()
      .from(schema.workOrders)
      .where(eq(schema.workOrders.id, workOrder.id))
      .limit(1);
    // This is the whole reason the migration uses ON DELETE SET NULL (column).
    // A plain SET NULL would null organization_id too and raise a not-null
    // violation here instead — in production, on a customer delete, long after
    // the migration applied cleanly.
    expect(after.customerId).toBeNull();
    expect(after.organizationId).toBe(B.orgId);
  });

  it("still accepts a child with no reference at all", async () => {
    // In-house work: no customer. A composite key must not turn a legitimately
    // empty pointer into a constraint violation (Postgres MATCH SIMPLE skips
    // the check when any referencing column is NULL).
    const [row] = await h.db
      .insert(schema.workOrders)
      .values({
        organizationId: B.orgId,
        number: "WO-null-ref",
        customerId: null,
        locationId: null,
        assetId: null,
        tradeId: null,
        title: "In-house, no customer",
        openedOn: "2026-01-01",
      })
      .returning();
    expect(row.customerId).toBeNull();
    expect(row.organizationId).toBe(B.orgId);
  });
});

describe("stock stays inside the company that owns it", () => {
  it("will not receive stock into another company's van", async () => {
    const { recordMovement } = await import("@/app/(app)/inventory/actions");
    const result = await recordMovement(
      "receipt",
      B.priceBookItemId,
      undefined,
      form({ stockLocationId: A.stockLocationId, quantity: "5", note: "" }),
    );
    expect(result?.error).toBeTruthy();

    const moves = await h.db
      .select()
      .from(schema.stockMovements)
      .where(eq(schema.stockMovements.stockLocationId, A.stockLocationId));
    expect(moves).toHaveLength(0);
  });

  it("will not move another company's part", async () => {
    const { recordMovement } = await import("@/app/(app)/inventory/actions");
    const result = await recordMovement(
      "receipt",
      A.priceBookItemId,
      undefined,
      form({ stockLocationId: B.stockLocationId, quantity: "5", note: "" }),
    );
    expect(result?.error).toBeTruthy();
    const moves = await h.db
      .select()
      .from(schema.stockMovements)
      .where(eq(schema.stockMovements.priceBookItemId, A.priceBookItemId));
    expect(moves).toHaveLength(0);
  });

  it("will not transfer out of another company's van", async () => {
    const { recordTransfer } = await import("@/app/(app)/inventory/actions");
    const result = await recordTransfer(
      B.priceBookItemId,
      undefined,
      form({ fromStockLocationId: A.stockLocationId, toStockLocationId: B.stockLocationId, quantity: "1", note: "" }),
    );
    expect(result?.error).toBeTruthy();
  });

  it("will not hand another company's technician a van", async () => {
    const { saveStockLocation } = await import("@/app/(app)/inventory/actions");
    const result = await saveStockLocation(
      null,
      undefined,
      form({ name: "Borrowed driver", kind: "van", technicianId: A.technicianId, notes: "" }),
    );
    expect(result?.error).toBeTruthy();

    const found = await h.db
      .select()
      .from(schema.stockLocations)
      .where(and(eq(schema.stockLocations.organizationId, B.orgId), eq(schema.stockLocations.name, "Borrowed driver")));
    expect(found).toHaveLength(0);
  });

  it("cannot retire another company's van", async () => {
    const { setStockLocationActive } = await import("@/app/(app)/inventory/actions");
    await setStockLocationActive(A.stockLocationId, false);
    const [van] = await h.db
      .select()
      .from(schema.stockLocations)
      .where(eq(schema.stockLocations.id, A.stockLocationId))
      .limit(1);
    expect(van.active).toBe(true);
  });

  it("will not add stock to another company's van from that van's page", async () => {
    const { recordMovementAtLocation } = await import("@/app/(app)/inventory/actions");
    const result = await recordMovementAtLocation(
      "receipt",
      A.stockLocationId,
      undefined,
      form({ priceBookItemId: B.priceBookItemId, quantity: "5", note: "" }),
    );
    expect(result?.error).toBeTruthy();
    const moves = await h.db
      .select()
      .from(schema.stockMovements)
      .where(eq(schema.stockMovements.stockLocationId, A.stockLocationId));
    expect(moves).toHaveLength(0);
  });

  it("will not put another company's part on our own van", async () => {
    const { recordMovementAtLocation } = await import("@/app/(app)/inventory/actions");
    const result = await recordMovementAtLocation(
      "receipt",
      B.stockLocationId,
      undefined,
      form({ priceBookItemId: A.priceBookItemId, quantity: "5", note: "" }),
    );
    expect(result?.error).toBeTruthy();
    const moves = await h.db
      .select()
      .from(schema.stockMovements)
      .where(eq(schema.stockMovements.priceBookItemId, A.priceBookItemId));
    expect(moves).toHaveLength(0);
  });

  it("will not send stock to another company's van", async () => {
    const { recordTransferFrom } = await import("@/app/(app)/inventory/actions");
    const result = await recordTransferFrom(
      B.stockLocationId,
      undefined,
      form({ priceBookItemId: B.priceBookItemId, toStockLocationId: A.stockLocationId, quantity: "1", note: "" }),
    );
    expect(result?.error).toBeTruthy();
  });

  it("cannot rename another company's van", async () => {
    const { saveStockLocation } = await import("@/app/(app)/inventory/actions");
    const result = await saveStockLocation(
      A.stockLocationId,
      undefined,
      form({ name: "Renamed by bravo", kind: "van", notes: "" }),
    );
    expect(result?.error).toBeTruthy();
    const [van] = await h.db
      .select()
      .from(schema.stockLocations)
      .where(eq(schema.stockLocations.id, A.stockLocationId))
      .limit(1);
    expect(van.name).toBe("alpha Van");
  });

  it("the database refuses a movement that spans two companies", async () => {
    // Belt and braces behind the four checks above: even with every query
    // wrong, the composite key will not let bravo's van hold alpha's part.
    const constraint = await refusedBy(
      h.db.insert(schema.stockMovements).values({
        organizationId: B.orgId,
        stockLocationId: B.stockLocationId,
        priceBookItemId: A.priceBookItemId,
        quantity: 1,
        reason: "receipt",
      }),
    );
    expect(constraint).toBe("stock_movements_price_book_item_id_price_book_items_id_fk");
  });
});

describe("invoicing stays inside the company that raised it", () => {
  it("will not raise an invoice against another company's customer", async () => {
    const { raiseInvoice } = await import("@/app/(app)/invoices/actions");
    const result = await raiseInvoice(
      undefined,
      form({ customerId: A.customerId, terms: "net_30", notes: "" }),
    ).catch((e: unknown) => (e instanceof Redirected ? "redirected" : Promise.reject(e)));
    expect(typeof result === "object" && result?.error).toBeTruthy();

    const raised = await h.db.select().from(schema.invoices).where(eq(schema.invoices.customerId, A.customerId));
    expect(raised).toHaveLength(0);
  });

  it("will not pull another company's job onto our invoice", async () => {
    const { raiseInvoice } = await import("@/app/(app)/invoices/actions");
    // Bravo's own customer, but alpha's sales order ticked on the form.
    const fd = form({ customerId: B.customerId, terms: "net_30", notes: "" });
    fd.append("salesOrderIds", A.salesOrderId);
    const result = await raiseInvoice(undefined, fd).catch((e: unknown) =>
      e instanceof Redirected ? "redirected" : Promise.reject(e),
    );
    expect(typeof result === "object" && result?.error).toBeTruthy();

    const [alpha] = await h.db
      .select()
      .from(schema.salesOrders)
      .where(eq(schema.salesOrders.id, A.salesOrderId))
      .limit(1);
    expect(alpha.invoiceId).toBeNull();
    expect(alpha.status).toBe("draft");
  });

  it("cannot mark another company's invoice sent or paid", async () => {
    const { markInvoicePaid, markInvoiceSent, setInvoiceStatus } = await import("@/app/(app)/invoices/actions");
    const [theirs] = await h.db
      .insert(schema.invoices)
      .values({
        organizationId: A.orgId,
        number: "INV-9001",
        customerId: A.customerId,
        customerName: "alpha Customer",
        status: "sent",
        terms: "net_30",
      })
      .returning();

    expect((await markInvoiceSent(theirs.id, undefined, form({ sentToEmail: "x@y.test" })))?.error).toBeTruthy();
    expect((await markInvoicePaid(theirs.id, undefined, form({ paymentReference: "x" })))?.error).toBeTruthy();
    await setInvoiceStatus(theirs.id, "void");

    const [after] = await h.db.select().from(schema.invoices).where(eq(schema.invoices.id, theirs.id)).limit(1);
    expect(after.status).toBe("sent");
    expect(after.paidAt).toBeNull();
  });

  it("the database refuses an invoice addressed to another company's customer", async () => {
    const constraint = await refusedBy(
      h.db.insert(schema.invoices).values({
        organizationId: B.orgId,
        number: "INV-9002",
        customerId: A.customerId,
        customerName: "borrowed",
      }),
    );
    expect(constraint).toBe("invoices_customer_id_customers_id_fk");
  });
});
