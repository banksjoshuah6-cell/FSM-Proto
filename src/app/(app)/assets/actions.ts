"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { schema, type Db } from "@/db";
import { invalid, type ActionState } from "@/lib/action-state";
import { authorize, logAudit } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { suggestTermDefaults } from "@/lib/domain/warranty";
import {
  fields,
  isUuid,
  optionalDate,
  optionalMoney,
  optionalWholeNumber,
  requiredDate,
  text,
} from "@/lib/validation";

const AssetSchema = z
  .object({
    name: z.string().trim().min(1, "Give the asset a name.").max(160),
    category: z.enum(CATEGORY_NAMES as [string, ...string[]], { error: "Pick a category." }),
    locationId: z.string().optional(),
    newLocation: text(120),
    manufacturer: text(),
    model: text(),
    serial: text(),
    installDate: optionalDate,
    purchaseCost: optionalMoney,
    replacementLow: optionalMoney,
    replacementHigh: optionalMoney,
    usefulLifeYears: optionalWholeNumber,
    notes: text(4000),
  })
  .refine((a) => a.replacementLow === null || a.replacementHigh === null || a.replacementLow <= a.replacementHigh, {
    message: "Low estimate can't be more than the high estimate.",
    path: ["replacementHigh"],
  });

/**
 * Uses an existing site of this organization, or creates one from a typed name.
 *
 * Site names are only unique within one customer, so the lookup has to match on
 * the customer too — otherwise a typed name could pick up an unrelated customer's
 * site. A typed name with no customer creates an in-house site, which is what
 * every site was before field service work existed.
 */
async function resolveLocation(
  db: Db,
  orgId: string,
  customerId: string | null,
  locationId: string | undefined,
  newLocation: string,
): Promise<string | null> {
  if (newLocation) {
    const [existing] = await db
      .select({ id: schema.locations.id })
      .from(schema.locations)
      .where(
        and(
          eq(schema.locations.organizationId, orgId),
          customerId ? eq(schema.locations.customerId, customerId) : isNull(schema.locations.customerId),
          eq(schema.locations.name, newLocation),
        ),
      )
      .limit(1);
    if (existing) return existing.id;
    const [created] = await db
      .insert(schema.locations)
      .values({ organizationId: orgId, customerId, name: newLocation })
      .returning({ id: schema.locations.id });
    return created.id;
  }
  if (!isUuid(locationId)) return null;
  const [owned] = await db
    .select({ id: schema.locations.id })
    .from(schema.locations)
    .where(and(eq(schema.locations.organizationId, orgId), eq(schema.locations.id, locationId)))
    .limit(1);
  return owned?.id ?? null;
}

export async function saveAsset(assetId: string | null, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = AssetSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const a = parsed.data;

  // A typed-in site belongs to no customer: picking a customer's site is done
  // through the dropdown, which already lists them grouped by customer.
  const locationId = await resolveLocation(db, ctx.orgId, null, a.locationId, a.newLocation);
  const row = {
    name: a.name,
    category: a.category,
    locationId,
    manufacturer: a.manufacturer,
    model: a.model,
    serial: a.serial,
    installDate: a.installDate,
    purchaseCostCents: a.purchaseCost,
    replacementLowCents: a.replacementLow,
    replacementHighCents: a.replacementHigh,
    usefulLifeYears: a.usefulLifeYears,
    notes: a.notes,
  };

  let id: string;
  if (assetId) {
    if (!isUuid(assetId)) return { error: "Asset not found.", values };
    const updated = await db
      .update(schema.assets)
      .set(row)
      .where(and(eq(schema.assets.organizationId, ctx.orgId), eq(schema.assets.id, assetId)))
      .returning({ id: schema.assets.id });
    if (!updated.length) return { error: "Asset not found.", values };
    id = assetId;
    await logAudit(db, ctx, `Updated asset “${a.name}”`, { type: "asset", id });
  } else {
    const [created] = await db.insert(schema.assets).values({ ...row, organizationId: ctx.orgId }).returning({ id: schema.assets.id });
    id = created.id;
    await logAudit(db, ctx, `Added asset “${a.name}”`, { type: "asset", id });
  }

  revalidatePath("/", "layout");
  redirect(`/assets/${id}`);
}

export async function archiveAsset(assetId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(assetId)) return;
  const [asset] = await db
    .update(schema.assets)
    .set({ archivedAt: new Date() })
    .where(and(eq(schema.assets.organizationId, ctx.orgId), eq(schema.assets.id, assetId)))
    .returning({ name: schema.assets.name });
  if (asset) await logAudit(db, ctx, `Archived asset “${asset.name}”`, { type: "asset", id: assetId });
  revalidatePath("/", "layout");
  redirect("/assets");
}

const TermSchema = z
  .object({
    component: z.string().trim().min(1, "Name the covered component, e.g. Compressor or Parts & Labor.").max(120),
    expiresOn: requiredDate,
    startsOn: optionalDate,
    coversAll: z.string().optional().transform((v) => v === "on"),
    keywords: text(300),
  })
  .refine((t) => !t.startsOn || t.startsOn <= t.expiresOn, { message: "Coverage has to start before it ends.", path: ["expiresOn"] });

export async function addWarrantyTerm(assetId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("manager");
  const values = fields(formData);
  const parsed = TermSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  if (!isUuid(assetId)) return { error: "Asset not found." };

  const [asset] = await db
    .select({ id: schema.assets.id, name: schema.assets.name })
    .from(schema.assets)
    .where(and(eq(schema.assets.organizationId, ctx.orgId), eq(schema.assets.id, assetId)))
    .limit(1);
  if (!asset) return { error: "Asset not found." };

  const t = parsed.data;
  const defaults = suggestTermDefaults(t.component);
  await db.insert(schema.warrantyTerms).values({
    organizationId: ctx.orgId,
    assetId,
    component: t.component,
    coversAll: t.coversAll,
    keywords: t.coversAll ? "" : t.keywords || defaults.keywords,
    startsOn: t.startsOn,
    expiresOn: t.expiresOn,
  });
  await logAudit(db, ctx, `Added ${t.component} warranty to “${asset.name}”`, { type: "asset", id: assetId });
  revalidatePath(`/assets/${assetId}`);
  return { ok: `${t.component} coverage added.` };
}

export async function deleteWarrantyTerm(termId: string): Promise<void> {
  const { ctx, db } = await authorize("manager");
  if (!isUuid(termId)) return;
  const [term] = await db
    .delete(schema.warrantyTerms)
    .where(and(eq(schema.warrantyTerms.organizationId, ctx.orgId), eq(schema.warrantyTerms.id, termId)))
    .returning({ assetId: schema.warrantyTerms.assetId, component: schema.warrantyTerms.component });
  if (term) {
    await logAudit(db, ctx, `Removed ${term.component} warranty`, { type: "asset", id: term.assetId });
    revalidatePath(`/assets/${term.assetId}`);
  }
}
