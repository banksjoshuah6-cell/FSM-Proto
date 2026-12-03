// Finds rows that point at another organization's data.
//
//   npm run db:preflight                     report and stop
//   FIX_CROSS_ORG=true npm run db:preflight  null those pointers, audit each one
//
// Run this before deploying the composite foreign keys in
// drizzle/0012_composite_org_fks.sql. Until that migration lands, every foreign
// key is single-column, so the database cannot tell that a work order and its
// customer are supposed to belong to the same company — and if any row already
// breaks that rule, the migration's ALTER will refuse to apply.
//
// By default this changes nothing. Nulling a pointer destroys a link somebody
// made, and whether that is the right repair depends on how the row got there,
// so the decision is deliberately a person's. FIX_CROSS_ORG=true is that
// decision, and it records every change in the audit log.
//
// Stop `npm run dev` first when using the built-in local database: only one
// program can have it open at a time.

import { sql } from "drizzle-orm";
import { getDb, schema, type Db } from "../src/db";

const FIX = process.env.FIX_CROSS_ORG === "true";

/** A single-column pointer from one organization-scoped table to another. */
interface Relationship {
  child: string;
  column: string;
  parent: string;
  nullable: boolean;
}

interface Violation extends Relationship {
  childId: string;
  childOrg: string;
  parentId: string;
  parentOrg: string;
}

/** Catalog identifiers only, but quoted and checked rather than trusted. */
function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`refusing to interpolate identifier: ${name}`);
  return `"${name}"`;
}

type Rows = Record<string, unknown>[];

function queryWith(db: Db) {
  return async (text: string): Promise<Rows> => {
    const result = (await db.execute(sql.raw(text))) as unknown as { rows?: Rows };
    return (Array.isArray(result) ? result : result.rows) ?? [];
  };
}

/**
 * Read the relationships out of the catalog rather than listing them here, so
 * this cannot drift from the schema as tables are added. Works before the
 * migration, where the keys are single-column, and after it, where they are
 * composite and the organization column is the one to ignore.
 */
async function discover(query: (text: string) => Promise<Rows>): Promise<Relationship[]> {
  const columns = await query(`
    SELECT table_name, column_name, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
  `);
  const hasOrg = new Set<string>();
  const nullable = new Map<string, boolean>();
  for (const c of columns) {
    const t = String(c.table_name);
    const col = String(c.column_name);
    if (col === "organization_id") hasOrg.add(t);
    nullable.set(`${t}.${col}`, c.is_nullable === "YES");
  }

  const keys = await query(`
    SELECT ch.relname AS child, pa.relname AS parent,
           -- ::text, not the bare attname. array_agg over a column of type
           -- name yields name[], and node-postgres has no parser for
           -- that type, so it arrives as the raw string
           -- "{organization_id,customer_id}" and the filter below is called on
           -- a string. PGlite hands back an array either way, which is how
           -- this survived until the script was first pointed at a real
           -- server. text[] is parsed by both.
           (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS child_columns
    FROM pg_constraint c
    JOIN pg_class ch ON ch.oid = c.conrelid
    JOIN pg_class pa ON pa.oid = c.confrelid
    WHERE c.contype = 'f' AND ch.relnamespace = 'public'::regnamespace
  `);

  const out: Relationship[] = [];
  for (const k of keys) {
    const child = String(k.child);
    const parent = String(k.parent);
    // The parent must be organization-scoped for the question to mean anything:
    // `users` is global, because one person can work for two contractors.
    if (!hasOrg.has(child) || !hasOrg.has(parent)) continue;
    // Said out loud rather than trusted, because the one way this has gone
    // wrong was a driver handing back the array as a string. "not a function"
    // is a poor way to learn that.
    if (!Array.isArray(k.child_columns)) {
      throw new Error(`expected an array of column names for ${child}, got ${typeof k.child_columns}: ${String(k.child_columns)}`);
    }
    const cols = (k.child_columns as string[]).filter((c) => c !== "organization_id");
    if (cols.length !== 1) continue;
    out.push({ child, column: cols[0], parent, nullable: nullable.get(`${child}.${cols[0]}`) ?? false });
  }
  return out.sort((a, b) => a.child.localeCompare(b.child) || a.column.localeCompare(b.column));
}

async function violationsOf(query: (text: string) => Promise<Rows>, r: Relationship): Promise<Violation[]> {
  const rows = await query(`
    SELECT c.id AS child_id, c.organization_id AS child_org,
           p.id AS parent_id, p.organization_id AS parent_org
    FROM ${ident(r.child)} c
    JOIN ${ident(r.parent)} p ON p.id = c.${ident(r.column)}
    WHERE c.${ident(r.column)} IS NOT NULL AND c.organization_id <> p.organization_id
    ORDER BY c.id
  `);
  return rows.map((row) => ({
    ...r,
    childId: String(row.child_id),
    childOrg: String(row.child_org),
    parentId: String(row.parent_id),
    parentOrg: String(row.parent_org),
  }));
}

function table(rows: string[][]): string {
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const line = (r: string[]) => r.map((cell, i) => cell.padEnd(width[i])).join("  ").trimEnd();
  return [line(rows[0]), width.map((w) => "-".repeat(w)).join("  "), ...rows.slice(1).map(line)].join("\n");
}

async function main(): Promise<number> {
  // Opening the database would otherwise run the very migration this script
  // exists to check for. getDb() reads this when it connects, not at import.
  process.env.SKIP_MIGRATIONS = "true";
  const db = await getDb();
  const query = queryWith(db);

  const relationships = await discover(query);
  console.log(`Checking ${relationships.length} organization-scoped relationships.\n`);

  const violations: Violation[] = [];
  for (const r of relationships) violations.push(...(await violationsOf(query, r)));

  if (violations.length === 0) {
    console.log("No cross-organization references. Safe to migrate.");
    return 0;
  }

  console.log(
    table([
      ["TABLE", "ROW ID", "COLUMN", "POINTS AT", "OWNED BY"],
      ...violations.map((v) => [v.child, v.childId, v.column, `${v.parent} ${v.parentId}`, v.parentOrg]),
    ]),
  );
  console.log(`\n${violations.length} cross-organization reference(s).`);

  // A NOT NULL pointer cannot be repaired by nulling it. Deleting the row or
  // re-homing it are both judgement calls about real work, and guessing wrong
  // loses data, so this stops and says so rather than picking one.
  const unfixable = violations.filter((v) => !v.nullable);
  if (unfixable.length) {
    console.log(`\n${unfixable.length} of those are on NOT NULL columns and cannot be repaired by nulling:`);
    for (const v of unfixable) console.log(`  ${v.child}.${v.column} on ${v.childId}`);
    console.log("Those rows need a decision: delete them, or move them to the right organization.");
  }

  if (!FIX) {
    console.log("\nNothing was changed. Re-run with FIX_CROSS_ORG=true to null the repairable pointers.");
    return 1;
  }

  if (unfixable.length) {
    console.log("\nRefusing to repair anything while unfixable rows remain. Deal with those first.");
    return 1;
  }

  for (const v of violations) {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql.raw(`UPDATE ${ident(v.child)} SET ${ident(v.column)} = NULL WHERE id = '${v.childId}'::uuid`),
      );
      await tx.insert(schema.auditLog).values({
        organizationId: v.childOrg,
        userId: null,
        action:
          `Tenant isolation repair: cleared ${v.child}.${v.column}, which pointed at ` +
          `${v.parent} ${v.parentId} belonging to another organization`,
        entityType: v.child,
        entityId: v.childId,
      });
    });
  }

  console.log(`\nCleared ${violations.length} pointer(s). Each one is recorded in the audit log.`);
  console.log("Re-run without FIX_CROSS_ORG to confirm, then migrate.");
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
