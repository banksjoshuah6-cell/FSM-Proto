import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// All money is stored as integer cents. All calendar dates are stored as
// YYYY-MM-DD strings. Every business table carries organization_id so each
// customer company only ever sees its own data.

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const day = (name: string) => date(name, { mode: "string" });

// "technician" is appended rather than ordered, so the generated migration stays a
// plain ALTER TYPE ... ADD VALUE. Role power is decided by src/lib/domain/roles.ts,
// never by this declaration order.
export const memberRole = pgEnum("member_role", ["owner", "admin", "manager", "viewer", "technician"]);
export const customerStatus = pgEnum("customer_status", ["active", "on_hold", "inactive"]);
export const workOrderPriority = pgEnum("work_order_priority", ["emergency", "urgent", "standard", "scheduled"]);
export const workOrderStatus = pgEnum("work_order_status", [
  "new",
  "scheduled",
  "in_progress",
  "awaiting_parts",
  "completed",
  "cancelled",
]);
export const visitStatus = pgEnum("visit_status", [
  "unassigned",
  "scheduled",
  "dispatched",
  "accepted",
  "traveling",
  "on_site",
  "paused",
  "completed",
  "cancelled",
]);
export const visitOutcome = pgEnum("visit_outcome", [
  "resolved",
  "follow_up_needed",
  "parts_needed",
  "no_access",
  "customer_declined",
]);
/** Why a job is parked. Dispatch's reason, shown to whoever picks it up later. */
export const visitHoldReason = pgEnum("visit_hold_reason", [
  "awaiting_parts",
  "awaiting_customer",
  "awaiting_access",
  "awaiting_schedule",
  "other",
]);
export const timeEntryKind = pgEnum("time_entry_kind", ["travel", "labor", "break"]);
export const deficiencySeverity = pgEnum("deficiency_severity", ["safety", "failing", "worn", "advisory"]);
export const deficiencyStatus = pgEnum("deficiency_status", [
  "open",
  "quoted",
  "approved",
  "declined",
  "scheduled",
  "resolved",
  "dismissed",
]);
export const salesOrderStatus = pgEnum("sales_order_status", ["draft", "ready", "invoiced", "cancelled"]);
export const salesOrderLineSource = pgEnum("sales_order_line_source", ["part", "time", "manual"]);
export const noteVisibility = pgEnum("note_visibility", ["internal", "customer"]);
/**
 * Who a work order comment is for. Widening, not a set of flags: a comment the
 * customer can read is necessarily one the technician can read too, so one
 * ordered setting cannot express a contradiction the way three booleans could.
 */
export const commentVisibility = pgEnum("comment_visibility", ["office", "technician", "customer"]);
export const attachmentKind = pgEnum("attachment_kind", ["photo", "signature", "document"]);
export const syncStatus = pgEnum("sync_status", ["applied", "rejected"]);
export const recordKind = pgEnum("record_kind", ["quote", "invoice"]);
export const recordStatus = pgEnum("record_status", ["pending", "approved", "declined", "unpaid", "paid"]);
export const lineKind = pgEnum("line_kind", ["part", "labor", "travel", "other"]);
export const warrantyClaimStatus = pgEnum("warranty_claim_status", ["none", "submitted", "recovered", "denied"]);
export const savingsType = pgEnum("savings_type", [
  "quote_negotiated",
  "warranty_recovered",
  "repair_avoided",
  "duplicate_prevented",
  "other",
]);

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  subscriptionCostCents: integer("subscription_cost_cents").notNull().default(0),
  // Bumped inside the transaction that creates a work order, so WO-1042 is
  // allocated atomically without a separate counter table.
  workOrderSeq: integer("work_order_seq").notNull().default(0),
  salesOrderSeq: integer("sales_order_seq").notNull().default(0),
  createdAt: createdAt(),
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
});

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull().default("viewer"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("memberships_org_user_uq").on(t.organizationId, t.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    // SHA-256 of the random token held in the browser cookie; the raw token is never stored.
    id: text("id").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/**
 * The companies this organization performs work for. Locations (sites) and the
 * assets at them hang off a customer. A NULL customer means an in-house site the
 * organization owns itself, which is how every row behaved before field service
 * work existed, so existing data keeps working untouched.
 */
export const customers = pgTable(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: customerStatus("status").notNull().default("active"),
    // ID from an accounting system, used to update instead of duplicate on re-import.
    accountRef: text("account_ref"),
    billingEmail: text("billing_email").notNull().default(""),
    phone: text("phone").notNull().default(""),
    poRequired: boolean("po_required").notNull().default(false),
    defaultLaborRateCents: integer("default_labor_rate_cents"),
    notes: text("notes").notNull().default(""),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("customers_org_name_uq").on(t.organizationId, t.name),
    uniqueIndex("customers_org_account_ref_uq").on(t.organizationId, t.accountRef),
  ],
);

export const locations = pgTable(
  "locations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    // NULL = a site this organization owns itself.
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    address: text("address").notNull().default(""),
    contactName: text("contact_name").notNull().default(""),
    contactPhone: text("contact_phone").notNull().default(""),
    // Gate codes, roof access, "ask for the kitchen manager" — read on site, offline.
    accessNotes: text("access_notes").notNull().default(""),
    // Recorded but not yet used: the schedule board assumes one timezone per
    // organization (APP_TIME_ZONE). Scheduling across timezones needs this column
    // to be honoured everywhere minutes-from-midnight are turned into an instant.
    timeZone: text("time_zone").notNull().default(""),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    createdAt: createdAt(),
  },
  // Site names are only unique within one customer: two customers may each have a
  // "Main Street". NULLS NOT DISTINCT keeps in-house sites (customer_id IS NULL)
  // unique by name exactly as the old (organization_id, name) index did.
  (t) => [unique("locations_org_customer_name_uq").on(t.organizationId, t.customerId, t.name).nullsNotDistinct()],
);

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    category: text("category").notNull(),
    manufacturer: text("manufacturer").notNull().default(""),
    model: text("model").notNull().default(""),
    serial: text("serial").notNull().default(""),
    installDate: day("install_date"),
    purchaseCostCents: integer("purchase_cost_cents"),
    replacementLowCents: integer("replacement_low_cents"),
    replacementHighCents: integer("replacement_high_cents"),
    usefulLifeYears: integer("useful_life_years"),
    source: text("source").notNull().default("manual"),
    // ID from the system the asset was imported from, used to update instead of duplicate on re-import.
    externalRef: text("external_ref"),
    notes: text("notes").notNull().default(""),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("assets_org_idx").on(t.organizationId),
    uniqueIndex("assets_org_external_ref_uq").on(t.organizationId, t.externalRef),
  ],
);

export const warrantyTerms = pgTable(
  "warranty_terms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id").notNull().references(() => assets.id, { onDelete: "cascade" }),
    component: text("component").notNull(),
    // True for full parts & labor coverage; otherwise only work matching a keyword is covered.
    coversAll: boolean("covers_all").notNull().default(false),
    keywords: text("keywords").notNull().default(""),
    startsOn: day("starts_on"),
    expiresOn: day("expires_on").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("warranty_terms_asset_idx").on(t.assetId)],
);

export const serviceRecords = pgTable(
  "service_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id").notNull().references(() => assets.id, { onDelete: "cascade" }),
    kind: recordKind("kind").notNull(),
    status: recordStatus("status").notNull(),
    vendorName: text("vendor_name").notNull(),
    docNumber: text("doc_number"),
    issuedOn: day("issued_on").notNull(),
    description: text("description").notNull().default(""),
    totalCents: integer("total_cents").notNull(),
    // What the vendor first asked for; total_cents drops when a quote is negotiated down.
    originalTotalCents: integer("original_total_cents").notNull(),
    challengedAt: timestamp("challenged_at", { withTimezone: true }),
    challengeTargetCents: integer("challenge_target_cents"),
    warrantyClaim: warrantyClaimStatus("warranty_claim").notNull().default("none"),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("service_records_org_idx").on(t.organizationId),
    index("service_records_asset_idx").on(t.assetId),
    uniqueIndex("service_records_doc_uq").on(t.organizationId, t.vendorName, t.kind, t.docNumber),
  ],
);

export const priceBookItems = pgTable(
  "price_book_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: lineKind("kind").notNull(),
    // Null means the price applies to every equipment category.
    category: text("category"),
    unit: text("unit").notNull().default("each"),
    lowCents: integer("low_cents").notNull(),
    highCents: integer("high_cents").notNull(),
    keywords: text("keywords").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("price_book_org_idx").on(t.organizationId)],
);

export const lineItems = pgTable(
  "line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    recordId: uuid("record_id").notNull().references(() => serviceRecords.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    description: text("description").notNull(),
    kind: lineKind("kind").notNull().default("part"),
    quantity: doublePrecision("quantity").notNull().default(1),
    amountCents: integer("amount_cents").notNull(),
    benchLowCents: integer("bench_low_cents"),
    benchHighCents: integer("bench_high_cents"),
    // "price_book" when matched automatically, "manual" when someone typed the range in.
    benchSource: text("bench_source"),
    priceBookItemId: uuid("price_book_item_id").references(() => priceBookItems.id, { onDelete: "set null" }),
  },
  (t) => [index("line_items_record_idx").on(t.recordId)],
);

export const savingsEntries = pgTable(
  "savings_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    type: savingsType("type").notNull(),
    amountCents: integer("amount_cents").notNull(),
    occurredOn: day("occurred_on").notNull(),
    assetId: uuid("asset_id").references(() => assets.id, { onDelete: "set null" }),
    recordId: uuid("record_id").references(() => serviceRecords.id, { onDelete: "set null" }),
    note: text("note").notNull().default(""),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("savings_org_idx").on(t.organizationId)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_org_idx").on(t.organizationId, t.createdAt)],
);

export const imports = pgTable("imports", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  fileName: text("file_name").notNull(),
  rowsTotal: integer("rows_total").notNull(),
  rowsImported: integer("rows_imported").notNull(),
  errors: jsonb("errors").$type<string[]>().notNull().default([]),
  createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Field service: who does the work.
// ---------------------------------------------------------------------------

/** A line of work — Refrigeration, HVAC, Electrical — used to match jobs to people. */
export const trades = pgTable(
  "trades",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Three or four characters, shown as the chip on a schedule board card.
    code: text("code").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("trades_org_name_uq").on(t.organizationId, t.name)],
);

export const technicians = pgTable(
  "technicians",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    // Nullable on purpose: dispatch can schedule a subcontractor who has no login.
    // The field app only works once this is set. Unique indexes treat NULLs as
    // distinct, so any number of login-less technicians can exist.
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    // Short enough for the board's row header, e.g. "J. Rivera".
    displayName: text("display_name").notNull(),
    phone: text("phone").notNull().default(""),
    employeeRef: text("employee_ref"),
    homeBaseLocationId: uuid("home_base_location_id").references(() => locations.id, { onDelete: "set null" }),
    // Minutes from local midnight. 420 = 07:00, 1020 = 17:00.
    shiftStartMinute: integer("shift_start_minute").notNull().default(420),
    shiftEndMinute: integer("shift_end_minute").notNull().default(1020),
    // Bookable minutes per day, which is less than the shift once breaks and
    // paperwork are taken out. Drives the week view's load bar.
    capacityMinutesPerDay: integer("capacity_minutes_per_day").notNull().default(480),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index("technicians_org_idx").on(t.organizationId),
    uniqueIndex("technicians_org_user_uq").on(t.organizationId, t.userId),
  ],
);

export const technicianTrades = pgTable(
  "technician_trades",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    technicianId: uuid("technician_id").notNull().references(() => technicians.id, { onDelete: "cascade" }),
    tradeId: uuid("trade_id").notNull().references(() => trades.id, { onDelete: "cascade" }),
    // 1 helper, 2 journeyman, 3 lead.
    level: integer("level").notNull().default(2),
  },
  (t) => [uniqueIndex("technician_trades_uq").on(t.technicianId, t.tradeId)],
);

// ---------------------------------------------------------------------------
// Field service: the work itself.
//
// A work order is the customer's problem. A visit is one trip to deal with it,
// and the visit is what gets scheduled — a job needing a return trip with parts
// is one work order with two visits, which is why the schedule board is built
// from visits rather than work orders.
// ---------------------------------------------------------------------------

export const workOrders = pgTable(
  "work_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    // "WO-1042", allocated from organizations.work_order_seq in the same transaction.
    number: text("number").notNull(),
    // NULL customer = in-house work on equipment the organization owns.
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    assetId: uuid("asset_id").references(() => assets.id, { onDelete: "set null" }),
    tradeId: uuid("trade_id").references(() => trades.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    reportedProblem: text("reported_problem").notNull().default(""),
    priority: workOrderPriority("priority").notNull().default("standard"),
    // Rolled up from the visits by rollUpWorkOrderStatus; never edited directly.
    status: workOrderStatus("status").notNull().default("new"),
    source: text("source").notNull().default("manual"),
    poNumber: text("po_number").notNull().default(""),
    // Not to exceed: the ceiling the customer authorised.
    nteCents: integer("nte_cents"),
    requestedByName: text("requested_by_name").notNull().default(""),
    requestedByPhone: text("requested_by_phone").notNull().default(""),
    promisedBy: timestamp("promised_by", { withTimezone: true }),
    openedOn: day("opened_on").notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // Set when a technician's offline work lands on a visit dispatch had already
    // cancelled. Surfaces at the top of the board for someone to sort out.
    needsReview: boolean("needs_review").notNull().default(false),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("work_orders_org_number_uq").on(t.organizationId, t.number),
    index("work_orders_org_status_idx").on(t.organizationId, t.status),
    index("work_orders_customer_idx").on(t.customerId),
    index("work_orders_location_idx").on(t.locationId),
  ],
);

export const visits = pgTable(
  "visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id, { onDelete: "cascade" }),
    // NULL = sitting in the dispatch backlog.
    technicianId: uuid("technician_id").references(() => technicians.id, { onDelete: "set null" }),
    // Visit 1, 2, 3 of this work order.
    seq: integer("seq").notNull().default(1),
    status: visitStatus("status").notNull().default("unassigned"),

    // --- the schedule: dispatch owns these ---
    // A calendar date plus minutes from local midnight rather than two instants.
    // See src/lib/domain/schedule.ts for why.
    scheduledDate: day("scheduled_date"),
    startMinute: integer("start_minute"),
    durationMinutes: integer("duration_minutes").notNull().default(120),
    // The window promised to the customer: "between 8 and 9".
    arrivalWindowMinutes: integer("arrival_window_minutes").notNull().default(60),

    // --- what happened: the technician owns these ---
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    travelStartedAt: timestamp("travel_started_at", { withTimezone: true }),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    outcome: visitOutcome("outcome"),
    workPerformed: text("work_performed").notNull().default(""),
    recommendations: text("recommendations").notNull().default(""),
    internalNotes: text("internal_notes").notNull().default(""),

    // --- parked by dispatch ---
    // A job stays open until it is completed; this is how dispatch keeps one
    // that cannot move yet out of a technician's queue without closing it.
    // Deliberately not a status: the visit keeps whatever state the work is
    // genuinely in, and this only decides whether it is on the phone.
    heldAt: timestamp("held_at", { withTimezone: true }),
    holdReason: visitHoldReason("hold_reason"),
    holdNote: text("hold_note").notNull().default(""),
    heldByUserId: uuid("held_by_user_id").references(() => users.id, { onDelete: "set null" }),

    // Bumped on every dispatch-side change. Advisory: a stale value tells the
    // sync endpoint the phone has not seen the latest, it does not block a write.
    lockVersion: integer("lock_version").notNull().default(0),
    assignedByUserId: uuid("assigned_by_user_id").references(() => users.id, { onDelete: "set null" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    // The schedule board's one query.
    index("visits_board_idx").on(t.organizationId, t.scheduledDate, t.technicianId, t.startMinute),
    // The field app's one query.
    index("visits_tech_day_idx").on(t.technicianId, t.scheduledDate),
    index("visits_wo_idx").on(t.workOrderId),
    // Visit numbers are allocated as max+1 inside a transaction; this is what
    // makes two people adding a visit at the same moment fail loudly rather
    // than both becoming "visit 2".
    uniqueIndex("visits_wo_seq_uq").on(t.workOrderId, t.seq),
    // The backlog rail.
    index("visits_org_status_idx").on(t.organizationId, t.status),
  ],
);

// ---------------------------------------------------------------------------
// Field service: what the technician recorded.
//
// Every table here is append-only and carries `client_id`, a UUID the phone
// generates before the row ever reaches the server. That column is the first
// line of defence against a queued offline write being applied twice: a replay
// collides with the unique index and does nothing. The sync_mutations ledger
// below is the second line, covering mutations that are not plain inserts.
// ---------------------------------------------------------------------------

export const timeEntries = pgTable(
  "time_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    visitId: uuid("visit_id").notNull().references(() => visits.id, { onDelete: "cascade" }),
    technicianId: uuid("technician_id").notNull().references(() => technicians.id, { onDelete: "cascade" }),
    kind: timeEntryKind("kind").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    // NULL means the clock is still running.
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // Authoritative once the clock stops. An offline stop sends this directly,
    // so an entry whose start was never delivered is still complete and correct.
    minutes: integer("minutes"),
    billable: boolean("billable").notNull().default(true),
    note: text("note").notNull().default(""),
    clientId: uuid("client_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("time_entries_client_uq").on(t.organizationId, t.clientId),
    index("time_entries_visit_idx").on(t.visitId),
  ],
);

export const visitParts = pgTable(
  "visit_parts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    visitId: uuid("visit_id").notNull().references(() => visits.id, { onDelete: "cascade" }),
    priceBookItemId: uuid("price_book_item_id").references(() => priceBookItems.id, { onDelete: "set null" }),
    description: text("description").notNull(),
    kind: lineKind("kind").notNull().default("part"),
    quantity: doublePrecision("quantity").notNull().default(1),
    unitCostCents: integer("unit_cost_cents"),
    unitPriceCents: integer("unit_price_cents"),
    // "price_book" when picked from the book, "manual" when typed in the field.
    source: text("source").notNull().default("price_book"),
    clientId: uuid("client_id").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("visit_parts_client_uq").on(t.organizationId, t.clientId),
    index("visit_parts_visit_idx").on(t.visitId),
  ],
);

export const visitNotes = pgTable(
  "visit_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    visitId: uuid("visit_id").notNull().references(() => visits.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    visibility: noteVisibility("visibility").notNull().default("internal"),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    clientId: uuid("client_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("visit_notes_client_uq").on(t.organizationId, t.clientId),
    index("visit_notes_visit_idx").on(t.visitId),
  ],
);

/**
 * Photos, signature images, and documents. Generic on purpose so it can later
 * hang off an asset or a work order without another table.
 *
 * The bytes live on disk, not in Postgres: the built-in database ships as a file
 * on one machine, and a few hundred megabytes of job photos would ruin both its
 * size and the backup story. `storage_key` is the one seam to change when these
 * move to object storage.
 */
export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    visitId: uuid("visit_id").references(() => visits.id, { onDelete: "cascade" }),
    workOrderId: uuid("work_order_id").references(() => workOrders.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id").references(() => assets.id, { onDelete: "set null" }),
    kind: attachmentKind("kind").notNull(),
    // before | after | nameplate | free text
    label: text("label").notNull().default(""),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    width: integer("width"),
    height: integer("height"),
    storageKey: text("storage_key").notNull(),
    sha256: text("sha256").notNull().default(""),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
    clientId: uuid("client_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("attachments_client_uq").on(t.organizationId, t.clientId),
    index("attachments_visit_idx").on(t.organizationId, t.visitId),
  ],
);

/**
 * The customer's sign-off. Separate from the signature image (which is just an
 * attachment) because this is the consent record: who agreed, to what wording,
 * at what time. One per visit, enforced by the database.
 */
export const visitSignoffs = pgTable(
  "visit_signoffs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    visitId: uuid("visit_id").notNull().references(() => visits.id, { onDelete: "cascade" }),
    signerName: text("signer_name").notNull(),
    signerTitle: text("signer_title").notNull().default(""),
    signerEmail: text("signer_email").notNull().default(""),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
    attachmentId: uuid("attachment_id").references(() => attachments.id, { onDelete: "set null" }),
    // Exactly the wording shown on the screen they signed, kept verbatim.
    agreementText: text("agreement_text").notNull(),
    minutesShown: integer("minutes_shown"),
    deviceId: text("device_id").notNull().default(""),
    clientId: uuid("client_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("visit_signoffs_visit_uq").on(t.organizationId, t.visitId)],
);

/**
 * The idempotency ledger. Every mutation the field app sends is recorded here
 * before it is applied, keyed by the UUID the device generated. A replay finds
 * the existing row and returns the stored result instead of applying anything,
 * so a retry after a dropped connection cannot double-log an hour of labour.
 */
export const syncMutations = pgTable(
  "sync_mutations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    clientMutationId: uuid("client_mutation_id").notNull(),
    deviceId: text("device_id").notNull(),
    type: text("type").notNull(),
    visitId: uuid("visit_id").references(() => visits.id, { onDelete: "set null" }),
    // Monotonic per device, so a batch can be applied in the order it happened.
    seq: integer("seq").notNull().default(0),
    status: syncStatus("status").notNull(),
    resultJson: jsonb("result_json").$type<Record<string, unknown>>().notNull().default({}),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    clientTimestamp: timestamp("client_timestamp", { withTimezone: true }),
    appliedAt: timestamp("applied_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // The key the whole protocol rests on.
    uniqueIndex("sync_mutations_key_uq").on(t.organizationId, t.clientMutationId),
    index("sync_mutations_device_idx").on(t.organizationId, t.deviceId, t.appliedAt),
  ],
);

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    userAgent: text("user_agent").notNull().default(""),
    appVersion: text("app_version").notNull().default(""),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("devices_org_device_uq").on(t.organizationId, t.deviceId)],
);

// ---------------------------------------------------------------------------
// Field service: what the work is worth, and what is still wrong.
// ---------------------------------------------------------------------------

/**
 * Something a technician found wrong that they are not fixing on this trip.
 *
 * Deficiencies do not raise work orders by themselves. They queue for the
 * office, who decide whether to quote the customer or simply book the repair —
 * a backlog full of work nobody has agreed to pay for is worse than a list
 * someone reads.
 */
export const deficiencies = pgTable(
  "deficiencies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    // Where it was found. The visit may be deleted long before the deficiency
    // is dealt with, so the asset and customer are what matter.
    visitId: uuid("visit_id").references(() => visits.id, { onDelete: "set null" }),
    workOrderId: uuid("work_order_id").references(() => workOrders.id, { onDelete: "set null" }),
    assetId: uuid("asset_id").references(() => assets.id, { onDelete: "set null" }),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    detail: text("detail").notNull().default(""),
    severity: deficiencySeverity("severity").notNull().default("worn"),
    status: deficiencyStatus("status").notNull().default("open"),
    /** The technician's rough idea of the cost, for the office to work from. */
    estimateCents: integer("estimate_cents"),
    partsNeeded: text("parts_needed").notNull().default(""),
    /** Set when the office turns this into work, so the loop can be closed. */
    resolvedWorkOrderId: uuid("resolved_work_order_id").references(() => workOrders.id, { onDelete: "set null" }),
    resolvedRecordId: uuid("resolved_record_id").references(() => serviceRecords.id, { onDelete: "set null" }),
    reportedByUserId: uuid("reported_by_user_id").references(() => users.id, { onDelete: "set null" }),
    reportedAt: timestamp("reported_at", { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    clientId: uuid("client_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("deficiencies_client_uq").on(t.organizationId, t.clientId),
    index("deficiencies_org_status_idx").on(t.organizationId, t.status),
    index("deficiencies_asset_idx").on(t.assetId),
  ],
);

/**
 * What the customer gets charged for a work order: parts off the van, labour
 * and travel. Built from the visits as they finish, then reviewed by the office.
 *
 * Not unique per work order, because a customer sometimes wants a return trip
 * billed separately — the office can split a visit onto its own sales order.
 */
export const salesOrders = pgTable(
  "sales_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    status: salesOrderStatus("status").notNull().default("draft"),
    poNumber: text("po_number").notNull().default(""),
    notes: text("notes").notNull().default(""),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("sales_orders_org_number_uq").on(t.organizationId, t.number),
    index("sales_orders_wo_idx").on(t.workOrderId),
    index("sales_orders_org_status_idx").on(t.organizationId, t.status),
    // A work order has at most one sales order still being built. Two syncs
    // landing together would otherwise each open one and strand half the lines.
    uniqueIndex("sales_orders_open_uq")
      .on(t.workOrderId)
      .where(sql`${t.status} in ('draft', 'ready')`),
  ],
);

/**
 * One chargeable line.
 *
 * `sourceType`/`sourceId` point back at the part or time entry the line was
 * built from, so finishing another visit updates the right lines instead of
 * duplicating them. Once the office edits a price, `overridden` stops
 * regeneration from undoing their decision.
 */
export const salesOrderLines = pgTable(
  "sales_order_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    salesOrderId: uuid("sales_order_id").notNull().references(() => salesOrders.id, { onDelete: "cascade" }),
    // Which trip produced it, which is what makes a split possible.
    visitId: uuid("visit_id").references(() => visits.id, { onDelete: "set null" }),
    position: integer("position").notNull().default(0),
    kind: lineKind("kind").notNull().default("part"),
    description: text("description").notNull(),
    quantity: doublePrecision("quantity").notNull().default(1),
    unitPriceCents: integer("unit_price_cents").notNull().default(0),
    unitCostCents: integer("unit_cost_cents"),
    taxable: boolean("taxable").notNull().default(true),
    sourceType: salesOrderLineSource("source_type").notNull().default("manual"),
    sourceId: uuid("source_id"),
    priceBookItemId: uuid("price_book_item_id").references(() => priceBookItems.id, { onDelete: "set null" }),
    /** True once a person changed the price or quantity by hand. */
    overridden: boolean("overridden").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("sales_order_lines_order_idx").on(t.salesOrderId),
    // One line per underlying record *per sales order*, so regeneration
    // updates instead of duplicating. `kind` is part of the key because a
    // single visit's time produces both a labour line and a travel line from
    // the same source. Scoped to the order: a cancelled order's lines must not
    // block the same work being billed on the replacement, and a return trip
    // split onto its own order is the whole reason there can be two.
    // Manual lines have a null source, and nulls do not collide.
    uniqueIndex("sales_order_lines_source_uq").on(t.salesOrderId, t.sourceType, t.sourceId, t.kind),
  ],
);

/**
 * Talk about a job, by whoever is working on it.
 *
 * Hung off the work order rather than the visit, because the point is the
 * customer's problem as a whole: dispatch, parts and the technician are all
 * discussing the same thing across however many trips it takes.
 *
 * Separate from visit_notes, which are a record of what happened on one trip
 * and belong to the job's history. This is the conversation about it.
 */
export const workOrderComments = pgTable(
  "work_order_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    workOrderId: uuid("work_order_id").notNull().references(() => workOrders.id, { onDelete: "cascade" }),
    // Set when the comment was written from a particular trip, so the timeline
    // can show it in context. Not required: most comments are about the job.
    visitId: uuid("visit_id").references(() => visits.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    visibility: commentVisibility("visibility").notNull().default("office"),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    /**
     * Who wrote it, copied at the time. The author's account may be removed
     * long before the job is argued about, and "someone, once" is no use when
     * you are working out who agreed to what.
     */
    authorName: text("author_name").notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    clientId: uuid("client_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("work_order_comments_client_uq").on(t.organizationId, t.clientId),
    index("work_order_comments_wo_idx").on(t.workOrderId, t.createdAt),
  ],
);

export type Role = (typeof memberRole.enumValues)[number];
export type CustomerStatus = (typeof customerStatus.enumValues)[number];
export type CommentVisibility = (typeof commentVisibility.enumValues)[number];
export type WorkOrderPriority = (typeof workOrderPriority.enumValues)[number];
export type DeficiencySeverity = (typeof deficiencySeverity.enumValues)[number];
export type DeficiencyStatus = (typeof deficiencyStatus.enumValues)[number];
export type SalesOrderStatus = (typeof salesOrderStatus.enumValues)[number];
export type SalesOrderLineSource = (typeof salesOrderLineSource.enumValues)[number];
export type TimeEntryKind = (typeof timeEntryKind.enumValues)[number];
export type NoteVisibility = (typeof noteVisibility.enumValues)[number];
export type AttachmentKind = (typeof attachmentKind.enumValues)[number];
export type WorkOrderStatus = (typeof workOrderStatus.enumValues)[number];
export type VisitStatus = (typeof visitStatus.enumValues)[number];
export type VisitOutcome = (typeof visitOutcome.enumValues)[number];
export type VisitHoldReason = (typeof visitHoldReason.enumValues)[number];
export type RecordKind = (typeof recordKind.enumValues)[number];
export type RecordStatus = (typeof recordStatus.enumValues)[number];
export type LineKind = (typeof lineKind.enumValues)[number];
export type SavingsType = (typeof savingsType.enumValues)[number];
