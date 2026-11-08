import { usefulLife } from "./health";
import { yearOf } from "./dates";

export type Bucket = "critical" | "recommended" | "deferrable";

export interface CapitalAsset {
  id: string;
  name: string;
  locationName: string | null;
  category: string;
  installDate: string | null;
  usefulLifeYears: number | null;
  replacementLowCents: number | null;
  replacementHighCents: number | null;
  healthScore: number;
}

export interface CapitalItem extends CapitalAsset {
  estimateCents: number;
  hasEstimate: boolean;
  projectedYear: number | null;
  overdue: boolean;
  bucket: Bucket;
}

export function bucketFor(healthScore: number): Bucket {
  if (healthScore < 40) return "critical";
  if (healthScore < 70) return "recommended";
  return "deferrable";
}

export function replacementEstimate(a: Pick<CapitalAsset, "replacementLowCents" | "replacementHighCents">): number | null {
  const { replacementLowCents: low, replacementHighCents: high } = a;
  if (low !== null && high !== null) return Math.round((low + high) / 2);
  return low ?? high ?? null;
}

export function buildCapitalPlan(assets: CapitalAsset[], asOf: string) {
  const thisYear = yearOf(asOf);
  const items: CapitalItem[] = assets.map((a) => {
    const estimate = replacementEstimate(a);
    const rawYear = a.installDate ? yearOf(a.installDate) + usefulLife(a) : null;
    return {
      ...a,
      estimateCents: estimate ?? 0,
      hasEstimate: estimate !== null,
      projectedYear: rawYear === null ? null : Math.max(rawYear, thisYear),
      overdue: rawYear !== null && rawYear < thisYear,
      bucket: bucketFor(a.healthScore),
    };
  });

  const sum = (bucket: Bucket) => items.filter((i) => i.bucket === bucket).reduce((s, i) => s + i.estimateCents, 0);
  const count = (bucket: Bucket) => items.filter((i) => i.bucket === bucket).length;

  const byYear = new Map<number, CapitalItem[]>();
  for (const item of items) {
    if (item.projectedYear === null) continue;
    byYear.set(item.projectedYear, [...(byYear.get(item.projectedYear) ?? []), item]);
  }
  const roadmap = [...byYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, yearItems]) => ({
      year,
      items: yearItems.sort((x, y) => x.healthScore - y.healthScore),
      totalCents: yearItems.reduce((s, i) => s + i.estimateCents, 0),
    }));

  return {
    items,
    totals: { critical: sum("critical"), recommended: sum("recommended"), deferrable: sum("deferrable") },
    counts: { critical: count("critical"), recommended: count("recommended"), deferrable: count("deferrable") },
    missingEstimates: items.filter((i) => !i.hasEstimate).length,
    unknownYear: items.filter((i) => i.projectedYear === null),
    roadmap,
  };
}

/**
 * Picks which safely-deferrable replacements to push out to free up
 * `targetCents`, starting with the healthiest assets.
 */
export function planDeferral(items: CapitalItem[], targetCents: number) {
  const candidates = items
    .filter((i) => i.bucket === "deferrable" && i.estimateCents > 0)
    .sort((a, b) => b.healthScore - a.healthScore || b.estimateCents - a.estimateCents);
  const chosen: CapitalItem[] = [];
  let freedCents = 0;
  for (const item of candidates) {
    if (freedCents >= targetCents) break;
    chosen.push(item);
    freedCents += item.estimateCents;
  }
  return { chosen, freedCents, shortfallCents: Math.max(0, targetCents - freedCents) };
}
