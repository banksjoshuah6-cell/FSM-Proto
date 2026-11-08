// WCAG contrast, so the palette can be checked rather than eyeballed.
//
// A copper accent on a warm off-white is the whole point of the brand, and it
// is also exactly the pairing that quietly fails an accessibility check: the
// fill reads beautifully at 24px and is unreadable at 11px. Rather than trust
// that, the ratios are computed here and pinned in contrast.test.ts, so
// re-valuing a token into an unreadable pair fails the build.

/** The six-digit (or shorthand) hex of a token, as channel values 0–255. */
function channels(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  const full = clean.length === 3 ? clean.replace(/./g, (c) => c + c) : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`Not a hex colour: ${hex}`);
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

/** One channel, linearised out of sRGB's gamma curve. */
function linear(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance, 0 (black) to 1 (white), per WCAG 2.1. */
export function luminance(hex: string): number {
  const [r, g, b] = channels(hex);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/**
 * The contrast ratio between two colours, 1 (identical) to 21 (black on white).
 *
 * Order does not matter: the lighter of the two is always the numerator.
 */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Body text and anything below 18.66px bold. */
export const AA_NORMAL = 4.5;
/** 18.66px bold or 24px and up. Also the floor for borders, icons and controls. */
export const AA_LARGE = 3;

export function meetsAA(a: string, b: string, size: "normal" | "large" = "normal"): boolean {
  return contrastRatio(a, b) >= (size === "large" ? AA_LARGE : AA_NORMAL);
}
