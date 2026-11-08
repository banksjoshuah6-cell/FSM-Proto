import { mkdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { Pool } from "pg";
import * as schema from "./schema";

export { schema };
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

// Runtime data locations, not code to bundle, so the bundler is told not to trace them.
const MIGRATIONS_FOLDER = path.join(/*turbopackIgnore: true*/ process.cwd(), "drizzle");

/**
 * With DATABASE_URL set, connects to that PostgreSQL server (any host: Neon,
 * Supabase, Azure, RDS, your own). Without it, runs an embedded PostgreSQL
 * stored in .data/pglite so the app works on a laptop with nothing installed.
 * Pending migrations are applied on first use either way.
 */
async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  const runMigrations = process.env.SKIP_MIGRATIONS !== "true";

  if (url) {
    const pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX ?? 10) });
    const db = drizzlePg({ client: pool, schema });
    if (runMigrations) await migratePg(db, { migrationsFolder: MIGRATIONS_FOLDER });
    return db as unknown as Db;
  }

  const dataDir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), process.env.PGLITE_DIR ?? ".data/pglite");
  mkdirSync(dataDir, { recursive: true });
  const db = drizzlePglite({ client: new PGlite(dataDir), schema });
  if (runMigrations) await migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return db as unknown as Db;
}

// One connection per server process, kept across hot reloads in development.
const holder = globalThis as unknown as { __aventraDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!holder.__aventraDb) {
    holder.__aventraDb = open().catch((error) => {
      holder.__aventraDb = undefined;
      throw error;
    });
  }
  return holder.__aventraDb;
}
