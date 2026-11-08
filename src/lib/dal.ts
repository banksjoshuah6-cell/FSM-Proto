import "server-only";
import { and, eq, gt } from "drizzle-orm";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getDb, schema, type Db } from "@/db";
import type { Role } from "@/db/schema";
import { hashSessionToken, readSessionToken } from "@/lib/auth/session";
import { can as roleCan, hasSurface, landingFor, type Surface } from "@/lib/domain/roles";

// Data Access Layer: every page and Server Action gets the signed-in user
// through these functions, and every query is scoped to ctx.orgId.
//
// The role rules themselves live in src/lib/domain/roles.ts so they can be tested
// without a database. This file is where they get enforced.

export { landingFor, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_ORDER, type Surface } from "@/lib/domain/roles";

export interface Ctx {
  userId: string;
  userName: string;
  email: string;
  orgId: string;
  orgName: string;
  role: Role;
}

export const getCurrentUser = cache(async (): Promise<Ctx | null> => {
  const token = await readSessionToken();
  if (!token) return null;
  const db = await getDb();
  const rows = await db
    .select({
      userId: schema.users.id,
      userName: schema.users.name,
      email: schema.users.email,
      orgId: schema.organizations.id,
      orgName: schema.organizations.name,
      role: schema.memberships.role,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.sessions.organizationId))
    .innerJoin(
      schema.memberships,
      and(eq(schema.memberships.userId, schema.users.id), eq(schema.memberships.organizationId, schema.organizations.id)),
    )
    .where(and(eq(schema.sessions.id, hashSessionToken(token)), gt(schema.sessions.expiresAt, new Date())))
    .limit(1);
  return rows[0] ?? null;
});

export function can(ctx: Pick<Ctx, "role">, minimum: Role): boolean {
  return roleCan(ctx.role, minimum);
}

/** For pages: sends signed-out visitors to the sign-in page. */
export async function requireUser(): Promise<Ctx> {
  const ctx = await getCurrentUser();
  if (!ctx) redirect("/login");
  return ctx;
}

/**
 * For office pages: signed in, and allowed in the office app at all. Called once
 * in src/app/(app)/layout.tsx, which is what keeps technicians out of every page
 * under it. Route Handlers do not run layouts, so they each need their own check.
 */
export async function requireOfficeUser(): Promise<Ctx> {
  const ctx = await requireUser();
  if (!hasSurface(ctx.role, "office")) redirect(landingFor(ctx.role));
  return ctx;
}

/** For field pages: signed in, and allowed in the technician app. */
export async function requireFieldUser(): Promise<Ctx> {
  const ctx = await requireUser();
  if (!hasSurface(ctx.role, "field")) redirect(landingFor(ctx.role));
  return ctx;
}

/** For Route Handlers, which never run a layout and must not redirect an API client. */
export async function requireSurface(surface: Surface): Promise<Ctx | null> {
  const ctx = await getCurrentUser();
  if (!ctx || !hasSurface(ctx.role, surface)) return null;
  return ctx;
}

export interface FieldCtx extends Ctx {
  technicianId: string;
  technicianName: string;
}

/**
 * Signed in, allowed in the field app, and holding a technician profile.
 *
 * The profile is what makes someone schedulable, and it is separate from the
 * account on purpose: dispatch can put a subcontractor on the board before any
 * login exists. The consequence is that a user can be allowed into the field
 * app and still have no jobs to show, which is a real state the UI explains
 * rather than an error.
 */
export interface FieldTechnician {
  id: string;
  displayName: string;
  shiftStartMinute: number;
  shiftEndMinute: number;
}

export async function getFieldContext(): Promise<{ ctx: Ctx; technician: FieldTechnician | null }> {
  const ctx = await requireFieldUser();
  const db = await getDb();
  const [row] = await db
    .select({
      id: schema.technicians.id,
      displayName: schema.technicians.displayName,
      shiftStartMinute: schema.technicians.shiftStartMinute,
      shiftEndMinute: schema.technicians.shiftEndMinute,
    })
    .from(schema.technicians)
    .where(
      and(
        eq(schema.technicians.organizationId, ctx.orgId),
        eq(schema.technicians.userId, ctx.userId),
        eq(schema.technicians.active, true),
      ),
    )
    .limit(1);
  return { ctx, technician: row ?? null };
}

export class PermissionError extends Error {
  constructor(message = "You don't have permission to do that.") {
    super(message);
    this.name = "PermissionError";
  }
}

/** For Server Actions: signed in, at least `minimum` role, plus a database handle. */
export async function authorize(minimum: Role): Promise<{ ctx: Ctx; db: Db }> {
  const ctx = await requireUser();
  if (!can(ctx, minimum)) throw new PermissionError();
  return { ctx, db: await getDb() };
}

export async function logAudit(
  db: Db,
  ctx: Ctx,
  action: string,
  entity?: { type: string; id: string },
): Promise<void> {
  await db.insert(schema.auditLog).values({
    organizationId: ctx.orgId,
    userId: ctx.userId,
    action,
    entityType: entity?.type ?? null,
    entityId: entity?.id ?? null,
  });
}
