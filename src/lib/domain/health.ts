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
  /** What we have billed this customer for work on this unit, to date. */
  repairSpendCents: number;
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
 * useful life, and what the customer has already spent repairing it relative
 * to what replacing it would cost.
 *
 * This is the number that earns a contractor the right to say "stop paying to
 * fix this". It used to be computed from a vendor's quotes and invoices, back
 * when the product audited the people doing the work; now it reads our own.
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

  if (asset.replacementLowCents && asset.repairSpendCents / asset.replacementLowCents > 0.35) {
    penalty += 25;
    reasons.push(
      `${formatMoney(asset.repairSpendCents)} of repairs against a ${formatMoney(asset.replacementLowCents)} replacement`,
    );
  }

  const score = 100 - Math.min(100, penalty);
  return { score, ...healthLabel(score), reasons };
}

/**
 * What a like-for-like replacement would cost, from the range on the asset.
 *
 * The midpoint when both ends are known, otherwise whichever end there is.
 * Null when nobody has recorded a replacement cost, which is the honest
 * answer — a guess here would end up in front of a customer.
 */
export function replacementEstimate(asset: {
  replacementLowCents: number | null;
  replacementHighCents: number | null;
}): number | null {
  const { replacementLowCents: low, replacementHighCents: high } = asset;
  if (low === null && high === null) return null;
  if (low === null) return high;
  if (high === null) return low;
  return Math.round((low + high) / 2);
}
