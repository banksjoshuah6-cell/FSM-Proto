import "server-only";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { schema, type Db } from "@/db";
import type { LineKind } from "@/db/schema";
import { benchmarkFromEntry, matchPriceBook, type PriceBookEntry } from "@/lib/domain/pricebook";
import { listPriceBook } from "@/lib/queries";

export interface LineBenchmark {
  benchLowCents: number | null;
  benchHighCents: number | null;
  benchSource: "price_book" | null;
  priceBookItemId: string | null;
}

/** Fair-price range for one quote line from the organization's price book, if an entry matches. */
export function benchmarkLine(
  line: { description: string; kind: LineKind; quantity: number },
  category: string,
  priceBook: PriceBookEntry[],
  workDescription = "",
): LineBenchmark {
  const entry = matchPriceBook(line, category, priceBook, workDescription);
  if (!entry) return { benchLowCents: null, benchHighCents: null, benchSource: null, priceBookItemId: null };
  return { ...benchmarkFromEntry(entry, line.quantity), benchSource: "price_book", priceBookItemId: entry.id };
}

/**
 * Re-matches every line on pending quotes against the current price book.
 * Ranges someone typed in by hand are left alone.
 */
export async function rebenchmarkOpenQuotes(db: Db, orgId: string): Promise<number> {
  const priceBook = await listPriceBook(db, orgId);
  const pending = await db
    .select({ id: schema.serviceRecords.id, category: schema.assets.category, description: schema.serviceRecords.description })
    .from(schema.serviceRecords)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.serviceRecords.assetId))
    .where(
      and(
        eq(schema.serviceRecords.organizationId, orgId),
        eq(schema.serviceRecords.kind, "quote"),
        eq(schema.serviceRecords.status, "pending"),
      ),
    );
  if (pending.length === 0) return 0;
  const recordInfo = new Map(pending.map((p) => [p.id, p]));

  const lines = await db
    .select()
    .from(schema.lineItems)
    .where(
      and(
        eq(schema.lineItems.organizationId, orgId),
        inArray(
          schema.lineItems.recordId,
          pending.map((p) => p.id),
        ),
        or(isNull(schema.lineItems.benchSource), eq(schema.lineItems.benchSource, "price_book")),
      ),
    );

  let changed = 0;
  for (const line of lines) {
    const info = recordInfo.get(line.recordId)!;
    const next = benchmarkLine(line, info.category, priceBook, info.description);
    if (
      next.benchLowCents !== line.benchLowCents ||
      next.benchHighCents !== line.benchHighCents ||
      next.priceBookItemId !== line.priceBookItemId
    ) {
      await db.update(schema.lineItems).set(next).where(eq(schema.lineItems.id, line.id));
      changed++;
    }
  }
  return changed;
}

/** True when a database error is a unique-constraint violation (Postgres code 23505). */
export function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === "23505") return true;
  }
  return false;
}
