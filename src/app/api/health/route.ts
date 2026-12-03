import { sql } from "drizzle-orm";
import { getDb } from "@/db";

// What the platform polls to decide whether this instance should get traffic.
//
// It answers for the database, not just for Node. A process that is listening
// but cannot reach PostgreSQL serves an error on every page, and a health check
// that only proved the port was open would keep that instance in the pool and
// call it healthy. So this goes all the way to the server and back.
//
// Reached through getDb() on purpose, which means it checks the exact pool the
// app uses — including that migrations applied. On a cold start it is often the
// request that runs them, so the first poll after a deploy can be the slow one;
// a platform health check retries, and the next poll gets the warm pool.
//
// Public, because src/proxy.ts excludes /api/ from the session check and a
// health checker sends no cookie. So it says whether the database answered and
// nothing else: no host, no error text, no version, no counts. The reason for a
// failure goes to the server log, where it needs an operator to read it.

export const dynamic = "force-dynamic";

/** Long enough to cover a cold pool, short enough to answer rather than hang. */
const TIMEOUT_MS = 5000;

const NO_STORE = {
  "cache-control": "no-store, no-cache, must-revalidate",
} as const;

export async function GET(): Promise<Response> {
  const startedAt = Date.now();

  try {
    // A blackholed connection never rejects, it just stops. Without a deadline
    // this endpoint would hang for as long as the platform allowed and be
    // recorded as a timeout, which reads as "the app is slow" rather than "the
    // database is gone". Losing the race is itself the diagnosis.
    await Promise.race([
      (async () => {
        const db = await getDb();
        await db.execute(sql`select 1`);
      })(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`database did not answer within ${TIMEOUT_MS}ms`)), TIMEOUT_MS),
      ),
    ]);

    return Response.json(
      { status: "ok", database: "ok", ms: Date.now() - startedAt },
      { status: 200, headers: NO_STORE },
    );
  } catch (error) {
    // The one place the detail exists. 503 rather than 500: the instance is
    // alive and telling you it cannot serve, which is what a load balancer
    // needs to know.
    console.error("[health] database check failed:", error);
    return Response.json(
      { status: "error", database: "unreachable", ms: Date.now() - startedAt },
      { status: 503, headers: NO_STORE },
    );
  }
}
