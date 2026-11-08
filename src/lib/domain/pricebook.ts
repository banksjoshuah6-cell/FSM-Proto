import type { LineKind } from "../../db/schema";

/** each / hour / trip ranges scale with the line's quantity; a "job" range is a flat price for the whole task. */
export type PriceUnit = "each" | "hour" | "trip" | "job";

export interface PriceBookEntry {
  id: string;
  name: string;
  kind: LineKind;
  category: string | null;
  unit: string;
  lowCents: number;
  highCents: number;
  keywords: string;
}

/** Phrases that identify a price-book entry in a line description: its name plus its keywords. */
export function matchPhrases(entry: Pick<PriceBookEntry, "name" | "keywords">): string[] {
  const phrases = [entry.name, ...entry.keywords.split(",")].map((p) => p.trim().toLowerCase()).filter(Boolean);
  return [...new Set(phrases)];
}

function bestMatch(text: string, kind: LineKind, category: string, entries: PriceBookEntry[]): PriceBookEntry | null {
  const haystack = text.toLowerCase();
  let best: { entry: PriceBookEntry; score: number } | null = null;
  for (const entry of entries) {
    if (entry.kind !== kind) continue;
    if (entry.category && entry.category !== category) continue;
    const hits = matchPhrases(entry).filter((p) => haystack.includes(p));
    if (hits.length === 0) continue;
    // Longer phrase matches are more specific; category-specific entries win ties.
    const score = Math.max(...hits.map((h) => h.length)) + (entry.category ? 0.5 : 0);
    if (!best || score > best.score) best = { entry, score };
  }
  return best?.entry ?? null;
}

/**
 * Finds the price-book entry for a quote line: same kind of line, a matching
 * category (or an any-category entry), and a name or keyword found in the line
 * description.
 *
 * Labor lines are often just "Labor — 3.5 hrs", so when nothing matches the
 * line itself, flat per-job labor entries are matched against the quote's work
 * description instead ("Blower motor replacement" → typical labor for that job).
 * That is what catches a vendor billing more hours than the job usually takes.
 */
export function matchPriceBook(
  line: { description: string; kind: LineKind },
  category: string,
  entries: PriceBookEntry[],
  workDescription = "",
): PriceBookEntry | null {
  const direct = bestMatch(line.description, line.kind, category, entries);
  if (direct || line.kind !== "labor" || !workDescription.trim()) return direct;
  return bestMatch(
    workDescription,
    "labor",
    category,
    entries.filter((e) => e.unit === "job"),
  );
}

/** Scales a per-unit range by the line's quantity; per-job ranges stay flat. */
export function benchmarkFromEntry(entry: Pick<PriceBookEntry, "lowCents" | "highCents" | "unit">, quantity: number) {
  const qty = entry.unit === "job" ? 1 : quantity > 0 ? quantity : 1;
  return { benchLowCents: Math.round(entry.lowCents * qty), benchHighCents: Math.round(entry.highCents * qty) };
}
