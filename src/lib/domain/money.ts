const wholeDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const exactDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Parses "$1,234.50", "1234.5", "(250)" or a number into integer cents. Returns null when blank or invalid. */
export function parseMoneyToCents(input: unknown): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? Math.round(input * 100) : null;
  const cleaned = String(input).trim().replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const negative = /^\(.*\)$/.test(cleaned);
  const value = Number(negative ? cleaned.slice(1, -1) : cleaned);
  if (!Number.isFinite(value)) return null;
  return Math.round((negative ? -value : value) * 100);
}

export function formatMoney(cents: number | null | undefined, opts: { exact?: boolean } = {}): string {
  if (cents === null || cents === undefined) return "—";
  return (opts.exact ? exactDollars : wholeDollars).format(cents / 100);
}

/** Value for a form input, e.g. 123450 -> "1234.50". */
export function centsToInput(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? "" : (cents / 100).toFixed(2);
}
