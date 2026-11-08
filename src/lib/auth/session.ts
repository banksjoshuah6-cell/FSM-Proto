import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb, schema } from "@/db";

export const SESSION_COOKIE = "aventra_session";
const SESSION_DAYS = 30;

/** Sessions are looked up by a hash of the cookie token, so a leaked database can't be used to sign in. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function cookieIsSecure(): boolean {
  // Browsers drop Secure cookies on plain http, so allow opting out when running `npm start` locally.
  return process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false";
}

/** Must be called from a Server Action or Route Handler (cookies can't be set while rendering). */
export async function createSession(userId: string, organizationId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  const db = await getDb();
  await db.insert(schema.sessions).values({ id: hashSessionToken(token), userId, organizationId, expiresAt });
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: cookieIsSecure(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function readSessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function destroySession(): Promise<void> {
  const token = await readSessionToken();
  if (token) {
    const db = await getDb();
    await db.delete(schema.sessions).where(eq(schema.sessions.id, hashSessionToken(token)));
  }
  (await cookies()).delete(SESSION_COOKIE);
}
