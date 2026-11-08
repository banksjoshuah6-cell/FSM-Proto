import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, luminance } from "./contrast";

// The palette, checked rather than trusted.
//
// These tests read globals.css and pull the real token values out of it, so
// they pin the stylesheet itself. Copying the hexes into the test would only
// prove the copy was self-consistent.
//
// Why bother: a copper accent on warm off-white is the brand, and it is also
// exactly the pairing that reads beautifully at 24px and is illegible at 11px.
// Without this, the only thing standing between a dispatcher and unreadable
// small text is somebody remembering to squint at it.

const CSS = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");

/** Token values from one block of the stylesheet. */
function tokens(startMarker: string): Record<string, string> {
  const start = CSS.indexOf(startMarker);
  if (start < 0) throw new Error(`No ${startMarker} block in globals.css`);
  const open = CSS.indexOf("{", start);
  const close = CSS.indexOf("\n}", open);
  const body = CSS.slice(open, close);
  const found: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/(--color-[a-z-]+):\s*(#[0-9a-fA-F]{3,8})/g)) {
    found[name] = value;
  }
  return found;
}

const light = tokens("@theme");
/** The dark board inherits anything it does not override. */
const dark = { ...light, ...tokens('[data-theme="dark"]') };

const AA_NORMAL = 4.5;
const AA_LARGE = 3;

describe("contrast helper", () => {
  it("matches the WCAG reference points", () => {
    expect(luminance("#ffffff")).toBeCloseTo(1, 5);
    expect(luminance("#000000")).toBeCloseTo(0, 5);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 1);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });

  it("does not care which way round the colours are given", () => {
    expect(contrastRatio("#1b1d21", "#f3efe6")).toBeCloseTo(contrastRatio("#f3efe6", "#1b1d21"), 10);
  });

  it("accepts shorthand hex and rejects nonsense", () => {
    expect(contrastRatio("#fff", "#000")).toBeCloseTo(21, 1);
    expect(() => contrastRatio("copper", "#fff")).toThrow();
  });
});

/** Every pair a reader actually has to read, in both themes. */
const PAIRS: { what: string; fg: string; bg: string; min: number }[] = [
  // Body and secondary text on both surfaces.
  { what: "body text on the page", fg: "--color-ink", bg: "--color-paper", min: AA_NORMAL },
  { what: "body text on a card", fg: "--color-ink", bg: "--color-surface", min: AA_NORMAL },
  { what: "secondary text on the page", fg: "--color-ink-soft", bg: "--color-paper", min: AA_NORMAL },
  { what: "secondary text on a card", fg: "--color-ink-soft", bg: "--color-surface", min: AA_NORMAL },

  // The brand's two jobs. `brand` is a fill and must only clear the 3:1 bar for
  // borders, icons and large type; `brand-deep` carries every piece of small text.
  { what: "copper as a fill or large type", fg: "--color-brand", bg: "--color-paper", min: AA_LARGE },
  { what: "copper text", fg: "--color-brand-deep", bg: "--color-paper", min: AA_NORMAL },
  { what: "copper text on its own wash", fg: "--color-brand-deep", bg: "--color-brand-pale", min: AA_NORMAL },
  { what: "the primary button label", fg: "--color-on-fill", bg: "--color-brand-deep", min: AA_NORMAL },

  // Status colours are read as text on their own pale wash — this is what the
  // badges and the field app's status chips do.
  { what: "ok text on its wash", fg: "--color-ok", bg: "--color-ok-pale", min: AA_NORMAL },
  { what: "warn text on its wash", fg: "--color-warn", bg: "--color-warn-pale", min: AA_NORMAL },
  { what: "bad text on its wash", fg: "--color-bad", bg: "--color-bad-pale", min: AA_NORMAL },
  { what: "ok text on the page", fg: "--color-ok", bg: "--color-paper", min: AA_NORMAL },
  { what: "warn text on the page", fg: "--color-warn", bg: "--color-paper", min: AA_NORMAL },
  { what: "bad text on the page", fg: "--color-bad", bg: "--color-paper", min: AA_NORMAL },

  // Solid status buttons: .btn-success and .btn-accent are white on a fill.
  { what: "the success button label", fg: "--color-on-fill", bg: "--color-ok", min: AA_NORMAL },
  { what: "the accent button label", fg: "--color-on-fill", bg: "--color-accent", min: AA_NORMAL },

  // The now line and the en-route status are marks, not text.
  { what: "the now line against the board", fg: "--color-accent", bg: "--color-paper", min: AA_LARGE },
  // Hairlines have to be visible without being loud.
  { what: "a hairline against the page", fg: "--color-line", bg: "--color-paper", min: 1.2 },
];

for (const [themeName, theme] of [
  ["light", light],
  ["dark board", dark],
] as const) {
  describe(`${themeName} palette`, () => {
    const resolve = (token: string) => (token.startsWith("#") ? token : theme[token]);

    it("defines every token the components use", () => {
      const required = new Set(PAIRS.flatMap((p) => [p.fg, p.bg]).filter((t) => !t.startsWith("#")));
      for (const token of required) expect(theme[token], `${token} is missing`).toBeTruthy();
    });

    for (const pair of PAIRS) {
      it(`${pair.what} clears ${pair.min}:1`, () => {
        const ratio = contrastRatio(resolve(pair.fg), resolve(pair.bg));
        expect(
          ratio,
          `${pair.fg} on ${pair.bg} is ${ratio.toFixed(2)}:1, needs ${pair.min}:1`,
        ).toBeGreaterThanOrEqual(pair.min);
      });
    }
  });
}

describe("the office chrome", () => {
  it("reads against the dark frame it sits on", () => {
    expect(contrastRatio(light["--color-chrome-text"], light["--color-chrome"])).toBeGreaterThanOrEqual(AA_NORMAL);
    // The dimmed nav labels and the copper sign-out link are both small text.
    expect(contrastRatio(light["--color-chrome-dim"], light["--color-chrome"])).toBeGreaterThanOrEqual(AA_NORMAL);
    expect(contrastRatio(light["--color-brand"], light["--color-chrome"])).toBeGreaterThanOrEqual(AA_NORMAL);
  });
});

describe("the two themes stay distinguishable", () => {
  it("inverts the page and the text", () => {
    // If someone re-values the dark block into something light, the board stops
    // being an ops console and this is the test that notices.
    expect(luminance(dark["--color-paper"])).toBeLessThan(0.1);
    expect(luminance(dark["--color-ink"])).toBeGreaterThan(0.5);
    expect(luminance(light["--color-paper"])).toBeGreaterThan(0.5);
    expect(luminance(light["--color-ink"])).toBeLessThan(0.1);
  });

  it("keeps a card distinct from the page it sits on", () => {
    for (const theme of [light, dark]) {
      expect(theme["--color-surface"]).not.toBe(theme["--color-paper"]);
    }
  });
});
