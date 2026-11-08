// Typical useful life in years, used when an asset doesn't have its own.
export const CATEGORIES = [
  { name: "Refrigeration", usefulLife: 12 },
  { name: "Cooking", usefulLife: 15 },
  { name: "HVAC", usefulLife: 15 },
  { name: "Ice Machine", usefulLife: 10 },
  { name: "Warewash", usefulLife: 12 },
  { name: "Plumbing", usefulLife: 20 },
  { name: "Other", usefulLife: 12 },
] as const;

export const CATEGORY_NAMES: string[] = CATEGORIES.map((c) => c.name);

export function defaultUsefulLife(category: string): number {
  return CATEGORIES.find((c) => c.name === category)?.usefulLife ?? 12;
}

/** Case-insensitive match against the known categories; anything else becomes "Other". */
export function normalizeCategory(input: unknown): string {
  const s = String(input ?? "").trim().toLowerCase();
  if (!s) return "Other";
  const exact = CATEGORIES.find((c) => c.name.toLowerCase() === s);
  if (exact) return exact.name;
  if (/refrig|cooler|freezer|walk-?in/.test(s)) return "Refrigeration";
  if (/hvac|rooftop|rtu|air cond|furnace|heat pump/.test(s)) return "HVAC";
  if (/ice/.test(s)) return "Ice Machine";
  if (/dish|warewash/.test(s)) return "Warewash";
  if (/range|oven|fryer|grill|cook|griddle|broiler/.test(s)) return "Cooking";
  if (/plumb|water heater|drain/.test(s)) return "Plumbing";
  return "Other";
}
