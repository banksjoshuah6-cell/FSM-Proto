import { cx } from "./ui";

// The wordmark, set in type rather than shipped as a picture.
//
// It used to be a 197 KB raster whose 5.73:1 aspect ratio was encoded in four
// separate numbers, tinted by a `brightness-0 invert` filter that only worked
// because the source happened to be dark and monochrome. Drawing it here means
// it is sharp at any size, re-tints with `currentColor`, and sits on a light or
// a dark surface without a filter.
//
// The mark is the same manifold gauge as the app icon (scripts/make-icons.mjs):
// a needle swung up-right across a short arc, which is the instrument this
// trade actually holds.

export function GaugeMark({ size = 20, className }: { size?: number; className?: string }) {
  // Drawn in a 24-box with the hub low, so the needle and its arc read as
  // centred even though the geometry is not.
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={cx("shrink-0", className)}>
      {/* Three ticks, not five. The wordmark renders this at about 20px, where
          a five-tick scale stops reading as a dial and becomes a scatter of
          dots — the app icon can afford the detail, this cannot. */}
      <g stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" opacity="0.5">
        <line x1="5.3" y1="10.3" x2="3.7" y2="9.0" />
        <line x1="12" y1="7.0" x2="12" y2="5.0" />
        <line x1="18.7" y1="10.3" x2="20.3" y2="9.0" />
      </g>
      {/* The needle, swung up-right to where a gauge sits under load. */}
      <path d="M13.44 16.58 L18 7.5 L10.56 14.42 Z" fill="currentColor" />
      <circle cx="12" cy="15.5" r="2.4" fill="currentColor" />
    </svg>
  );
}

/**
 * The full lockup: mark plus name.
 *
 * `tone="chrome"` is for the dark sidebar and the auth hero, where the name is
 * bone and the mark is copper. `tone="ink"` is for a light surface.
 */
export function Wordmark({
  size = "md",
  tone = "chrome",
  className,
}: {
  size?: "sm" | "md";
  tone?: "chrome" | "ink";
  className?: string;
}) {
  const text = size === "sm" ? "text-[17px]" : "text-[21px]";
  return (
    <span className={cx("inline-flex items-center gap-2", className)}>
      <GaugeMark size={size === "sm" ? 19 : 23} className="text-brand" />
      <span
        className={cx(
          text,
          "font-semibold leading-none tracking-[-0.01em]",
          tone === "chrome" ? "text-chrome-text" : "text-ink",
        )}
      >
        Brazely
      </span>
    </span>
  );
}
