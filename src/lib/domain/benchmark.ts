export interface BenchLine {
  amountCents: number;
  benchLowCents: number | null;
  benchHighCents: number | null;
}

export type LineStatus = "over" | "under" | "in_range" | "no_benchmark";

export function lineStatus(line: BenchLine): { status: LineStatus; overCents: number } {
  if (line.benchLowCents === null || line.benchHighCents === null) return { status: "no_benchmark", overCents: 0 };
  if (line.amountCents > line.benchHighCents) return { status: "over", overCents: line.amountCents - line.benchHighCents };
  if (line.amountCents < line.benchLowCents) return { status: "under", overCents: 0 };
  return { status: "in_range", overCents: 0 };
}

export interface QuoteAudit {
  hasBenchmark: boolean;
  /** Every line has a fair-price range. */
  fullyBenchmarked: boolean;
  benchLowCents: number;
  benchHighCents: number;
  /** Quoted amount on lines that have no range; excluded from the comparison. */
  unbenchmarkedCents: number;
  /** How far the current total (less unbenchmarked lines) sits above the fair-price ceiling. */
  overCents: number;
  overPct: number;
  flaggedLines: number;
}

/**
 * Compares a quote's current total against the sum of its line benchmarks.
 * Uses the current total rather than the line sum so a quote that has been
 * negotiated down stops being flagged once it's back in range.
 */
export function auditQuote(lines: BenchLine[], totalCents: number): QuoteAudit {
  let benchLowCents = 0;
  let benchHighCents = 0;
  let unbenchmarkedCents = 0;
  let flaggedLines = 0;
  let benchmarked = 0;
  for (const line of lines) {
    const { status } = lineStatus(line);
    if (status === "no_benchmark") {
      unbenchmarkedCents += line.amountCents;
      continue;
    }
    benchmarked++;
    benchLowCents += line.benchLowCents!;
    benchHighCents += line.benchHighCents!;
    if (status === "over") flaggedLines++;
  }
  const hasBenchmark = benchmarked > 0;
  const comparable = totalCents - unbenchmarkedCents;
  const overCents = hasBenchmark ? Math.max(0, comparable - benchHighCents) : 0;
  const overPct = hasBenchmark && benchHighCents > 0 ? Math.round((overCents / benchHighCents) * 100) : 0;
  return {
    hasBenchmark,
    fullyBenchmarked: hasBenchmark && benchmarked === lines.length,
    benchLowCents,
    benchHighCents,
    unbenchmarkedCents,
    overCents,
    overPct,
    flaggedLines,
  };
}
