"use server";

import { randomBytes } from "node:crypto";
import { and, count, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { schema, type Db } from "@/db";
import type { Role } from "@/db/schema";
import { invalid, type ActionState } from "@/lib/action-state";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { authorize, logAudit, ROLE_LABELS, type Ctx } from "@/lib/dal";
import { seedDemoData } from "@/lib/demo-data";
import { todayIso } from "@/lib/domain/dates";
import { fields, isUuid } from "@/lib/validation";

const ROLES = ["owner", "admin", "manager", "viewer", "technician"] as const;

const OrgSchema = z.object({
  name: z.string().trim().min(2, "Enter the company name.").max(120),
});

export async function updateOrganization(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const values = fields(formData);
  const parsed = OrgSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  await db
    .update(schema.organizations)
    .set({ name: parsed.data.name })
    .where(eq(schema.organizations.id, ctx.orgId));
  await logAudit(db, ctx, "Updated company settings");
  revalidatePath("/", "layout");
  return { ok: "Saved." };
}

const LocationSchema = z.object({
  name: z.string().trim().min(2, "Enter a location name.").max(120),
  address: z.string().trim().max(300).optional().transform((v) => v ?? ""),
});

export async function addLocation(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const values = fields(formData);
  const parsed = LocationSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const inserted = await db
    .insert(schema.locations)
    .values({ organizationId: ctx.orgId, ...parsed.data })
    .onConflictDoNothing()
    .returning({ id: schema.locations.id });
  if (!inserted.length) return { error: "A location with that name already exists.", values };
  await logAudit(db, ctx, `Added location “${parsed.data.name}”`);
  revalidatePath("/", "layout");
  return { ok: `${parsed.data.name} added.` };
}

export async function deleteLocation(locationId: string): Promise<void> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(locationId)) return;
  const [loc] = await db
    .delete(schema.locations)
    .where(and(eq(schema.locations.organizationId, ctx.orgId), eq(schema.locations.id, locationId)))
    .returning({ name: schema.locations.name });
  if (loc) await logAudit(db, ctx, `Removed location “${loc.name}” (its assets now have no location)`);
  revalidatePath("/", "layout");
}

async function ownerCount(db: Db, orgId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.organizationId, orgId), eq(schema.memberships.role, "owner")));
  return row.n;
}

/** Admins manage everyone below owner; only owners can grant, change, or remove the owner role. */
function mayAssign(ctx: Ctx, from: Role | null, to: Role): boolean {
  if (ctx.role === "owner") return true;
  return from !== "owner" && to !== "owner";
}

const MemberSchema = z.object({
  name: z.string().trim().min(2, "Enter their name.").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.")),
  role: z.enum(ROLES),
  password: z
    .string()
    .optional()
    .refine((v) => !v || v.length >= 10, "Use at least 10 characters, or leave blank to generate one."),
});

export async function addTeamMember(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const values = fields(formData);
  const parsed = MemberSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, { ...values, password: "" });
  const m = parsed.data;
  if (!mayAssign(ctx, null, m.role)) return { error: "Only an owner can add another owner.", values };

  const [existingUser] = await db.select().from(schema.users).where(eq(schema.users.email, m.email)).limit(1);
  if (existingUser) {
    const [already] = await db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.organizationId, ctx.orgId), eq(schema.memberships.userId, existingUser.id)))
      .limit(1);
    if (already) return { error: `${m.email} is already on the team.`, values };
    await db.insert(schema.memberships).values({ organizationId: ctx.orgId, userId: existingUser.id, role: m.role });
    await logAudit(db, ctx, `Added ${existingUser.name} as ${ROLE_LABELS[m.role]}`);
    revalidatePath("/settings");
    // Deliberately not their name. Accounts are global, so typing an address
    // that belongs to someone at another contractor used to echo back the real
    // name on it — an email-address-to-name lookup over every user in the
    // product, available to any admin. The audit entry still records it,
    // because by this point they are genuinely on this team.
    return {
      ok: `${m.email} already has a Brazely account and can now sign in to ${ctx.orgName} with their existing password.`,
    };
  }

  const password = m.password || randomBytes(9).toString("base64url");
  await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(schema.users)
      .values({ email: m.email, name: m.name, passwordHash: await hashPassword(password) })
      .returning({ id: schema.users.id });
    await tx.insert(schema.memberships).values({ organizationId: ctx.orgId, userId: user.id, role: m.role });
  });
  await logAudit(db, ctx, `Added ${m.name} (${m.email}) as ${ROLE_LABELS[m.role]}`);
  revalidatePath("/settings");
  return {
    ok: m.password
      ? `${m.name} can now sign in with the password you set.`
      : `${m.name} can now sign in as ${m.email} with the temporary password ${password}. Share it with them privately; it won't be shown again.`,
  };
}

export async function changeRole(membershipId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("admin");
  const parsed = z.enum(ROLES).safeParse(formData.get("role"));
  if (!parsed.success || !isUuid(membershipId)) return { error: "Pick a role." };
  const [member] = await db
    .select({ m: schema.memberships, name: schema.users.name })
    .from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(and(eq(schema.memberships.organizationId, ctx.orgId), eq(schema.memberships.id, membershipId)))
    .limit(1);
  if (!member) return { error: "Team member not found." };
  const to = parsed.data;
  if (member.m.role === to) return { ok: "No change." };
  if (!mayAssign(ctx, member.m.role, to)) return { error: "Only an owner can change owner access." };
  if (member.m.role === "owner" && (await ownerCount(db, ctx.orgId)) <= 1) return { error: "There has to be at least one owner." };

  await db
    .update(schema.memberships)
    .set({ role: to })
    .where(and(eq(schema.memberships.organizationId, ctx.orgId), eq(schema.memberships.id, membershipId)));
  await logAudit(db, ctx, `Changed ${member.name} from ${ROLE_LABELS[member.m.role]} to ${ROLE_LABELS[to]}`);
  revalidatePath("/", "layout");
  return { ok: "Role updated." };
}

export async function removeMember(membershipId: string): Promise<void> {
  const { ctx, db } = await authorize("admin");
  if (!isUuid(membershipId)) return;
  const [member] = await db
    .select({ m: schema.memberships, name: schema.users.name })
    .from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(and(eq(schema.memberships.organizationId, ctx.orgId), eq(schema.memberships.id, membershipId)))
    .limit(1);
  if (!member || member.m.userId === ctx.userId) return;
  if (!mayAssign(ctx, member.m.role, "viewer")) return;
  if (member.m.role === "owner" && (await ownerCount(db, ctx.orgId)) <= 1) return;

  await db.transaction(async (tx) => {
    await tx
      .delete(schema.memberships)
      .where(and(eq(schema.memberships.organizationId, ctx.orgId), eq(schema.memberships.id, membershipId)));
    // Sign them out of this organization everywhere.
    await tx.delete(schema.sessions).where(and(eq(schema.sessions.userId, member.m.userId), eq(schema.sessions.organizationId, ctx.orgId)));
  });
  await logAudit(db, ctx, `Removed ${member.name} from the team`);
  revalidatePath("/settings");
}

const PasswordSchema = z
  .object({
    current: z.string().min(1, "Enter your current password."),
    next: z.string().min(10, "Use at least 10 characters.").max(200),
    confirm: z.string(),
  })
  .refine((p) => p.next === p.confirm, { message: "The new passwords don't match.", path: ["confirm"] });

export async function changePassword(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const { ctx, db } = await authorize("viewer");
  const parsed = PasswordSchema.safeParse(fields(formData));
  if (!parsed.success) return invalid(parsed.error);
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, ctx.userId)).limit(1);
  if (!user || !(await verifyPassword(parsed.data.current, user.passwordHash))) return { fieldErrors: { current: ["That isn't your current password."] } };
  await db.update(schema.users).set({ passwordHash: await hashPassword(parsed.data.next) }).where(eq(schema.users.id, ctx.userId));
  await logAudit(db, ctx, "Changed their password");
  return { ok: "Password changed." };
}

export async function loadSampleData(): Promise<void> {
  const { ctx, db } = await authorize("admin");
  const [row] = await db
    .select({ n: count() })
    .from(schema.assets)
    .where(and(eq(schema.assets.organizationId, ctx.orgId), isNull(schema.assets.archivedAt)));
  if (row.n > 0) return;
  await seedDemoData(db, ctx.orgId, ctx.userId, todayIso());
  revalidatePath("/", "layout");
  redirect("/dispatch");
}
