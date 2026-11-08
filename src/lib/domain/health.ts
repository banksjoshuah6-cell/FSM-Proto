import { defaultUsefulLife } from "./categories";
import type { Tone } from "./tone";

export type { Tone };
import { ageYears, daysBetween } from "./dates";
import { formatMoney } from "./money";

export interface HealthAsset {
  category: string;
  installDate: string | null;
  usefulLifeYears: number | null;
  replacementLowCents: number | null;
  warrantyTerms: { expiresOn: string }[];
  records: { kind: "quote" | "invoice"; status: string; totalCents: number }[];
}

export interface HealthResult {
  score: number;
  label: "Healthy" | "Monitor" | "Replacement candidate";
  tone: Tone;
  reasons: string[];
}

export const WARRANTY_SOON_DAYS = 120;

export function usefulLife(asset: { category: string; usefulLifeYears: number | null }): number {
  return asset.usefulLifeYears ?? defaultUsefulLife(asset.category);
}

export function healthLabel(score: number): Pick<HealthResult, "label" | "tone"> {
  if (score >= 70) return { label: "Healthy", tone: "green" };
  if (score >= 40) return { label: "Monitor", tone: "amber" };
  return { label: "Replacement candidate", tone: "red" };
}

export function warrantyStatus(terms: { expiresOn: string }[], asOf: string) {
  if (terms.length === 0) return { label: "None on file", tone: "amber" as Tone, latestExpiry: null };
  const latestExpiry = terms.map((t) => t.expiresOn).sort().at(-1)!;
  const daysLeft = daysBetween(asOf, latestExpiry);
  if (daysLeft < 0) return { label: "Expired", tone: "red" as Tone, latestExpiry };
  if (daysLeft < WARRANTY_SOON_DAYS) return { label: "Expiring soon", tone: "amber" as Tone, latestExpiry };
  return { label: "Covered", tone: "green" as Tone, latestExpiry };
}

/**
 * One 0–100 score per asset. Points come off for warranty status, age against
 * useful life, open quotes, and repair spend relative to replacement cost.
 */
export function assessHealth(asset: HealthAsset, asOf: string): HealthResult {
  let penalty = 0;
  const reasons: string[] = [];

  const warranty = warrantyStatus(asset.warrantyTerms, asOf);
  if (warranty.label === "Expired") {
    penalty += 30;
    reasons.push("Warranty expired");
  } else if (warranty.label === "None on file") {
    penalty += 10;
    reasons.push("No warranty on file");
  } else if (warranty.label === "Expiring soon") {
    penalty += 15;
    reasons.push("Warranty expiring soon");
  }

  if (asset.installDate) {
    const ratio = ageYears(asset.installDate, asOf) / usefulLife(asset);
    if (ratio >= 1) {
      penalty += 40;
      reasons.push("Past typical useful life");
    } else if (ratio >= 0.8) {
      penalty += 22;
      reasons.push("Approaching end of useful life");
    }
  }

  const openQuotes = asset.records.filter((r) => r.kind === "quote" && r.status === "pending");
  if (openQuotes.length > 0) {
    penalty += 20;
    reasons.push("Open quote of " + formatMoney(openQuotes.reduce((s, r) => s + r.totalCents, 0)));
  }

  const repairSpend = asset.records.filter((r) => r.kind === "invoice").reduce((s, r) => s + r.totalCents, 0);
  if (asset.replacementLowCents && repairSpend / asset.replacementLowCents > 0.35) {
    penalty += 15;
    reasons.push("Repair spend over 35% of replacement cost");
  }

  const score = 100 - Math.min(100, penalty);
  return { score, ...healthLabel(score), reasons };
}

/** Straight-line depreciation to a 10% salvage value over the asset's useful life. */
export function currentValueCents(
  asset: { purchaseCostCents: number | null; installDate: string | null; category: string; usefulLifeYears: number | null },
  asOf: string,
): number | null {
  if (asset.purchaseCostCents === null) return null;
  if (!asset.installDate) return asset.purchaseCostCents;
  const ratio = Math.min(Math.max(ageYears(asset.installDate, asOf), 0) / usefulLife(asset), 1);
  const salvage = 0.1;
  return Math.round(asset.purchaseCostCents * (1 - ratio * (1 - salvage)));
}
