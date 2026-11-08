"use server";

import { revalidatePath } from "next/cache";
import { schema } from "@/db";
import { rebenchmarkOpenQuotes } from "@/lib/benchmarking";
import { authorize, logAudit } from "@/lib/dal";
import { IMPORT_SPECS, type ImportKind } from "@/lib/import/columns";
import { importAssets, importPriceBook, importRecords, type ImportResult } from "@/lib/import/importers";
import { parseSpreadsheet } from "@/lib/import/parse";
import { listPriceBook } from "@/lib/queries";

export type ImportState = { error?: string; result?: ImportResult; kind?: ImportKind } | undefined;

const MAX_BYTES = 9 * 1024 * 1024;
const MAX_ROWS = 10_000;

export async function runImport(_prev: ImportState, formData: FormData): Promise<ImportState> {
  const { ctx, db } = await authorize("admin");
  const kind = String(formData.get("kind")) as ImportKind;
  if (!(kind in IMPORT_SPECS)) return { error: "Choose what you're importing." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a file to upload.", kind };
  if (file.size > MAX_BYTES) return { error: "That file is over 9 MB. Split it into smaller files.", kind };

  const { rows, error } = parseSpreadsheet(file.name, Buffer.from(await file.arrayBuffer()));
  if (error) return { error, kind };
  if (rows.length === 0) return { error: "No rows found. Is the first row the column headers?", kind };
  if (rows.length > MAX_ROWS) return { error: `That's ${rows.length.toLocaleString()} rows; the limit is ${MAX_ROWS.toLocaleString()} per file.`, kind };

  const missing = IMPORT_SPECS[kind].columns
    .filter((c) => c.required)
    .filter((c) => ![c.key, ...c.aliases].some((name) => name in rows[0]));
  if (missing.length) return { error: `Missing required column${missing.length > 1 ? "s" : ""}: ${missing.map((c) => c.key).join(", ")}.`, kind };

  let result: ImportResult;
  if (kind === "assets") result = await importAssets(db, ctx.orgId, rows);
  else if (kind === "records") result = await importRecords(db, ctx.orgId, rows, await listPriceBook(db, ctx.orgId));
  else {
    result = await importPriceBook(db, ctx.orgId, rows);
    await rebenchmarkOpenQuotes(db, ctx.orgId);
  }

  await db.insert(schema.imports).values({
    organizationId: ctx.orgId,
    kind,
    fileName: file.name.slice(0, 200),
    rowsTotal: result.total,
    rowsImported: result.imported + result.updated,
    errors: result.errors.slice(0, 200),
    createdByUserId: ctx.userId,
  });
  await logAudit(db, ctx, `Imported ${IMPORT_SPECS[kind].title.toLowerCase()} from ${file.name}: ${result.imported} new, ${result.updated} updated, ${result.skipped} skipped`);
  revalidatePath("/", "layout");
  return { result, kind };
}
