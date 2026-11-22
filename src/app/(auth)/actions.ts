"use server";

import { asc, count, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb, schema } from "@/db";
import type { Role } from "@/db/schema";
import { formValues, invalid, type ActionState } from "@/lib/action-state";
import { hasSurface, landingFor, type Surface } from "@/lib/domain/roles";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { createSession, destroySession } from "@/lib/auth/session";
import { clearFailures, isRateLimited, recordFailure } from "@/lib/rate-limit";

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Enter a valid email address."));

const SignUpSchema = z.object({
  company: z.string().trim().min(2, "Enter your company name.").max(120),
  name: z.string().trim().min(2, "Enter your name.").max(120),
  email,
  password: z.string().min(10, "Use at least 10 characters.").max(200),
});

const SignInSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password."),
});

/**
 * Only allow redirects back into this app after sign-in, and only into the app
 * this role is allowed to open — otherwise a technician following a bookmarked
 * /dispatch link would land somewhere the layout immediately bounces them off.
 */
function safeNext(value: FormDataEntryValue | null, role: Role): string {
  const next = String(value ?? "");
  // Parsed against a fixed origin rather than inspected with startsWith: a
  // browser reads "/\evil.com" as "//evil.com", so a prefix check alone lets a
  // crafted sign-in link bounce someone off the site after they log in. If the
  // parser resolves to anywhere but our own origin, it was never a path.
  let parsed: URL;
  try {
    parsed = new URL(next, "http://brazely.local");
  } catch {
    return landingFor(role);
  }
  const internal = parsed.origin === "http://brazely.local" && !next.includes("\\") && !parsed.pathname.startsWith("/login");
  if (!internal) return landingFor(role);
  const path = parsed.pathname + parsed.search;
  const wanted: Surface = path === "/field" || path.startsWith("/field/") ? "field" : "office";
  return hasSurface(role, wanted) ? path : landingFor(role);
}

/**
 * New sign-ups create a whole new organization, which is why this is closed in
 * production unless ALLOW_SIGNUP=true says otherwise.
 *
 * The default used to be open, closed only by remembering to set
 * ALLOW_SIGNUP=false. That is the wrong way round for the thing it guards: a
 * forgotten variable left anybody who found the URL able to create a workspace
 * inside the deployment, and the failure was invisible — nothing looks wrong on
 * a login page that offers a sign-up link. Development stays open, because
 * needing a flag set to use your own machine is friction for nothing.
 *
 * The very first account can always be created either way, so a fresh install
 * is never locked out of itself.
 */
export async function signupAllowed(): Promise<boolean> {
  const closed = process.env.ALLOW_SIGNUP === "false" || (process.env.NODE_ENV === "production" && process.env.ALLOW_SIGNUP !== "true");
  if (!closed) return true;
  const db = await getDb();
  const [row] = await db.select({ n: count() }).from(schema.users);
  return row.n === 0;
}

export async function signUp(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData, ["company", "name", "email"]);
  const parsed = SignUpSchema.safeParse({ ...values, password: formData.get("password") });
  if (!parsed.success) return invalid(parsed.error, values);
  if (!(await signupAllowed())) return { error: "Sign-up is closed. Ask your Brazely admin for an invitation.", values };

  const db = await getDb();
  const { company, name, password } = parsed.data;
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, parsed.data.email)).limit(1);
  if (existing) return { error: "An account with that email already exists. Sign in instead.", values };

  const passwordHash = await hashPassword(password);
  const { orgId, userId } = await db.transaction(async (tx) => {
    const [org] = await tx.insert(schema.organizations).values({ name: company }).returning({ id: schema.organizations.id });
    const [user] = await tx.insert(schema.users).values({ email: parsed.data.email, name, passwordHash }).returning({ id: schema.users.id });
    await tx.insert(schema.memberships).values({ organizationId: org.id, userId: user.id, role: "owner" });
    await tx.insert(schema.auditLog).values({ organizationId: org.id, userId: user.id, action: `Created ${company} on Brazely` });
    return { orgId: org.id, userId: user.id };
  });

  await createSession(userId, orgId);
  redirect("/dispatch");
}

export async function signIn(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData, ["email"]);
  const parsed = SignInSchema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return invalid(parsed.error, values);

  const key = parsed.data.email;
  if (isRateLimited(key)) return { error: "Too many failed attempts. Wait 15 minutes and try again.", values };

  const db = await getDb();
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, key)).limit(1);
  const passwordOk = await verifyPassword(parsed.data.password, user?.passwordHash ?? null);
  if (!user || !passwordOk) {
    recordFailure(key);
    return { error: "Email or password is incorrect.", values };
  }

  const [membership] = await db
    .select()
    .from(schema.memberships)
    .where(eq(schema.memberships.userId, user.id))
    .orderBy(asc(schema.memberships.createdAt))
    .limit(1);
  if (!membership) return { error: "Your account isn't part of an organization. Ask your admin to add you.", values };

  clearFailures(key);
  await createSession(user.id, membership.organizationId);
  redirect(safeNext(formData.get("next"), membership.role));
}

export async function signOut(): Promise<void> {
  await destroySession();
  redirect("/login");
}
