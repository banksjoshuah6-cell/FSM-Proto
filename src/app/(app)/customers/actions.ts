"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { schema } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit, ownedId } from "@/lib/dal";
import { fields, isUuid, optionalMoney, text } from "@/lib/validation";

const CustomerSchema = z.object({
  name: z.string().trim().min(2, "Enter the customer's name.").max(120),
  status: z.enum(schema.customerStatus.enumValues),
  accountRef: text(60),
  billingEmail: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || z.string().pipe(z.email()).safeParse(v).success, "Enter a valid email address.")
    .transform((v) => v ?? ""),
  phone: text(40),
  poRequired: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "true"),
  defaultLaborRate: optionalMoney,
  notes: text(4000),
});

export async function saveCustomer(customerId: string | null, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const values = fields(formData);
  const parsed = CustomerSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const c = parsed.data;

  const row = {
    name: c.name,
    status: c.status,
    // Blank is stored as NULL so the unique index does not collide on "".
    accountRef: c.accountRef || null,
    billingEmail: c.billingEmail,
    phone: c.phone,
    poRequired: c.poRequired,
    defaultLaborRateCents: c.defaultLaborRate,
    notes: c.notes,
  };

  // Two customers cannot share a name or an accounting reference, and the
  // database says so. Catch it here so the form explains itself.
  const clash = await nameOrRefClash(db, ctx.orgId, customerId, c.name, row.accountRef);
  if (clash) return { error: clash, values };

  if (customerId) {
    if (!isUuid(customerId)) return { error: "Customer not found.", values };
    const [updated] = await db
      .update(schema.customers)
      .set(row)
      .where(and(eq(schema.customers.organizationId, ctx.orgId), eq(schema.customers.id, customerId)))
      .returning({ id: schema.customers.id });
    if (!updated) return { error: "Customer not found.", values };
    await logAudit(db, ctx, `Updated customer “${c.name}”`, { type: "customer", id: customerId });
    revalidatePath("/customers");
    redirect(`/customers/${customerId}`);
  }

  const [created] = await db
    .insert(schema.customers)
    .values({ organizationId: ctx.orgId, ...row })
    .returning({ id: schema.customers.id });
  await logAudit(db, ctx, `Added customer “${c.name}”`, { type: "customer", id: created.id });
  revalidatePath("/customers");
  redirect(`/customers/${created.id}`);
}

async function nameOrRefClash(
  db: Awaited<ReturnType<typeof authorize>>["db"],
  orgId: string,
  excludeId: string | null,
  name: string,
  accountRef: string | null,
): Promise<string | null> {
  const rows = await db
    .select({ id: schema.customers.id, name: schema.customers.name, accountRef: schema.customers.accountRef })
    .from(schema.customers)
    .where(eq(schema.customers.organizationId, orgId));
  for (const row of rows) {
    if (row.id === excludeId) continue;
    if (row.name.toLowerCase() === name.toLowerCase()) return `“${row.name}” is already a customer.`;
    if (accountRef && row.accountRef && row.accountRef.toLowerCase() === accountRef.toLowerCase()) {
      return `Account reference “${accountRef}” is already used by “${row.name}”.`;
    }
  }
  return null;
}

const SiteSchema = z.object({
  name: z.string().trim().min(2, "Enter the site name.").max(160),
  address: text(300),
  contactName: text(120),
  contactPhone: text(40),
  accessNotes: text(2000),
});

/** Adds a site to a customer. Site names only have to be unique per customer. */
export async function addCustomerSite(customerId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(customerId)) return { error: "Customer not found." };
  const values = fields(formData);
  const parsed = SiteSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const s = parsed.data;

  const [customer] = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(and(eq(schema.customers.organizationId, ctx.orgId), eq(schema.customers.id, customerId)))
    .limit(1);
  if (!customer) return { error: "Customer not found.", values };

  const [existing] = await db
    .select({ id: schema.locations.id })
    .from(schema.locations)
    .where(
      and(
        eq(schema.locations.organizationId, ctx.orgId),
        eq(schema.locations.customerId, customerId),
        eq(schema.locations.name, s.name),
      ),
    )
    .limit(1);
  if (existing) return { error: `“${s.name}” is already a site for ${customer.name}.`, values };

  await db.insert(schema.locations).values({ organizationId: ctx.orgId, customerId, ...s });
  await logAudit(db, ctx, `Added site “${s.name}” to ${customer.name}`, { type: "customer", id: customerId });
  revalidatePath(`/customers/${customerId}`);
  return { ok: `${s.name} added.` };
}

/**
 * Moves an existing in-house site under a customer, for workspaces that tracked
 * their estate before they started dispatching work to it.
 */
export async function assignSiteToCustomer(customerId: string, formData: FormData): Promise<void> {
  const { ctx, db } = await authorize("admin");
  const locationId = String(formData.get("locationId") ?? "");
  if (!isUuid(customerId) || !isUuid(locationId)) return;

  // The site is scoped by the where clause below, but the customer is only
  // written — nothing in the statement checks who owns it, and a single-column
  // foreign key will happily accept another organization's customer. Looked up
  // first so the site cannot be handed to a stranger.
  if (!(await ownedId(db, ctx.orgId, schema.customers, customerId))) return;

  const [moved] = await db
    .update(schema.locations)
    .set({ customerId })
    .where(
      and(
        eq(schema.locations.organizationId, ctx.orgId),
        eq(schema.locations.id, locationId),
        // Only an unassigned site can be claimed: moving one customer's site to
        // another would silently re-bill its history.
        isNull(schema.locations.customerId),
      ),
    )
    .returning({ name: schema.locations.name });
  if (moved) await logAudit(db, ctx, `Moved site “${moved.name}” under a customer`, { type: "customer", id: customerId });
  revalidatePath(`/customers/${customerId}`);
}

export async function setCustomerArchived(customerId: string, archived: boolean): Promise<void> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(customerId)) return;
  const [row] = await db
    .update(schema.customers)
    .set({ archivedAt: archived ? new Date() : null, status: archived ? "inactive" : "active" })
    .where(and(eq(schema.customers.organizationId, ctx.orgId), eq(schema.customers.id, customerId)))
    .returning({ name: schema.customers.name });
  if (row) await logAudit(db, ctx, `${archived ? "Archived" : "Restored"} customer “${row.name}”`, { type: "customer", id: customerId });
  revalidatePath("/customers");
  revalidatePath(`/customers/${customerId}`);
}
