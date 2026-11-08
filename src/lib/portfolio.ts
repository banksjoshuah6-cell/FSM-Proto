import type { CapitalAsset } from "@/lib/domain/capital";
import type { PortfolioAsset } from "@/lib/queries";

export function toCapitalAssets(portfolio: PortfolioAsset[]): CapitalAsset[] {
  return portfolio.map((a) => ({
    id: a.id,
    name: a.name,
    locationName: a.locationName,
    category: a.category,
    installDate: a.installDate,
    usefulLifeYears: a.usefulLifeYears,
    replacementLowCents: a.replacementLowCents,
    replacementHighCents: a.replacementHighCents,
    healthScore: a.health.score,
  }));
}

export function sumCents<T>(rows: T[], pick: (row: T) => number): number {
  return rows.reduce((total, row) => total + pick(row), 0);
}

/** Repair spend to date: invoiced work, whether paid or not. */
export function repairSpendCents(asset: Pick<PortfolioAsset, "records">): number {
  return sumCents(
    asset.records.filter((r) => r.kind === "invoice"),
    (r) => r.totalCents,
  );
}
