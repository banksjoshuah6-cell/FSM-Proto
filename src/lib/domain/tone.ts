/**
 * The colour vocabulary every status in the app speaks.
 *
 * Its own module because `BadgeTone` in src/components/ui.tsx builds on it,
 * which means every badge, chip and KPI in the product depends on this type.
 * It used to live in the asset-health module, so deleting that module would
 * have taken the entire component library down with it.
 */
export type Tone = "green" | "amber" | "red";
