// Generates the installable app's icons and the favicon.
//
//   node scripts/make-icons.mjs
//
// The mark is a manifold gauge: a copper needle swung up-right across a short
// arc of ticks, on graphite. A gauge is the instrument this trade actually
// holds, it carries the brand's copper, and — unlike a wordmark or a monogram —
// it is still legible at 48px on a home screen.
//
// Drawn here rather than committed as an opaque binary, so the colour or the
// shape can be changed by editing a few constants instead of opening an image
// editor. Written with zlib and a scanline polygon fill rather than a
// dependency: the project has no image library and this does not justify one.

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// Kept in step with --color-chrome, --color-brand and --color-chrome-dim in
// src/app/globals.css. There is no way to import a CSS custom property here,
// so this is the one place the values are repeated on purpose.
const GRAPHITE = [0x15, 0x17, 0x1a];
const COPPER = [0xc2, 0x68, 0x3a];
const STEEL = [0xa8, 0xa2, 0x9a];

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  const crcInput = Buffer.concat([Buffer.from(type, "ascii"), data]);
  out.writeUInt32BE(crc32(crcInput), 8 + data.length);
  return out;
}

/** Encodes an RGB pixel buffer as a PNG. */
function encodePng(width, height, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  // Each scanline is prefixed with a filter byte; 0 means "none".
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    rgb.copy(raw, rowStart + 1, y * width * 3, (y + 1) * width * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Even-odd point-in-polygon test. */
function inside(polygon, x, y) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** A point at `radius` from the hub, `deg` clockwise from straight up. */
function atAngle(cx, cy, radius, deg) {
  const r = ((deg - 90) * Math.PI) / 180;
  return [cx + radius * Math.cos(r), cy + radius * Math.sin(r)];
}

/** A bar of the given half-thickness laid along a radius, as a quad. */
function radialBar(cx, cy, innerR, outerR, deg, halfThickness) {
  const along = ((deg - 90) * Math.PI) / 180;
  // Perpendicular to the bar, so thickness is measured across it.
  const nx = -Math.sin(along) * halfThickness;
  const ny = Math.cos(along) * halfThickness;
  const [ix, iy] = atAngle(cx, cy, innerR, deg);
  const [ox, oy] = atAngle(cx, cy, outerR, deg);
  return [
    [ix + nx, iy + ny],
    [ox + nx, oy + ny],
    [ox - nx, oy - ny],
    [ix - nx, iy - ny],
  ];
}

/** An n-gon standing in for a circle; 20 sides is smooth at every size used. */
function disc(cx, cy, radius, sides = 20) {
  return Array.from({ length: sides }, (_, i) => atAngle(cx, cy, radius, (360 / sides) * i));
}

/**
 * The needle: a long wedge from a wide base at the hub to a point at the tip,
 * which is what makes it read as an instrument rather than a line.
 */
function needle(cx, cy, length, deg, baseHalf) {
  const back = atAngle(cx, cy, -length * 0.16, deg);
  const tip = atAngle(cx, cy, length, deg);
  const along = ((deg - 90) * Math.PI) / 180;
  const nx = -Math.sin(along) * baseHalf;
  const ny = Math.cos(along) * baseHalf;
  return [
    [back[0] + nx, back[1] + ny],
    tip,
    [back[0] - nx, back[1] - ny],
  ];
}

function render(size, markScale) {
  const rgb = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    rgb[i * 3] = GRAPHITE[0];
    rgb[i * 3 + 1] = GRAPHITE[1];
    rgb[i * 3 + 2] = GRAPHITE[2];
  }

  const cx = size / 2;
  const span = size * markScale;
  // The hub sits low, so the needle and its arc together look centred.
  const cy = size / 2 + span * 0.26;
  const reach = span * 0.62;

  const shapes = [];

  // The tick arc: five marks from -62° to +62°, the outer two shorter so the
  // arc reads as a scale rather than a starburst.
  const ticks = [-62, -31, 0, 31, 62];
  for (const deg of ticks) {
    const major = Math.abs(deg) !== 62;
    shapes.push({
      polygon: radialBar(
        cx,
        cy,
        reach * (major ? 0.72 : 0.80),
        reach * 1.0,
        deg,
        Math.max(0.8, span * (major ? 0.045 : 0.038)),
      ),
      color: STEEL,
    });
  }

  // The needle, swung up-right to where a gauge sits under load.
  shapes.push({ polygon: needle(cx, cy, reach * 1.0, 34, Math.max(1, span * 0.062)), color: COPPER });
  shapes.push({ polygon: disc(cx, cy, Math.max(1, span * 0.1)), color: COPPER });

  // 3x3 supersampling, so the diagonals are not a staircase.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      for (const { polygon, color } of shapes) {
        let hits = 0;
        for (let sy = 0; sy < 3; sy++) {
          for (let sx = 0; sx < 3; sx++) {
            if (inside(polygon, x + (sx + 0.5) / 3, y + (sy + 0.5) / 3)) hits++;
          }
        }
        if (!hits) continue;
        const a = hits / 9;
        const i = (y * size + x) * 3;
        // Painted in order, so the needle sits over the ticks it crosses.
        for (let c = 0; c < 3; c++) rgb[i + c] = Math.round(rgb[i + c] * (1 - a) + color[c] * a);
      }
    }
  }
  return encodePng(size, size, rgb);
}

mkdirSync(path.join("public", "icons"), { recursive: true });

const files = [
  // A maskable icon is cropped to a circle on Android, so its mark has to sit
  // well inside the canvas; the plain icons can use more of the space.
  [path.join("public", "icons", "icon-192.png"), 192, 0.68],
  [path.join("public", "icons", "icon-512.png"), 512, 0.68],
  [path.join("public", "icons", "icon-maskable-512.png"), 512, 0.48],
  // iOS ignores the manifest icons for Add to Home Screen and wants this one.
  [path.join("public", "apple-touch-icon.png"), 180, 0.64],
  // Next's file convention, which replaces the hand-made favicon.ico.
  [path.join("src", "app", "icon.png"), 64, 0.72],
];

for (const [file, size, scale] of files) {
  const png = render(size, scale);
  writeFileSync(file, png);
  console.log(`${file}  ${size}x${size}  ${(png.length / 1024).toFixed(1)} KB`);
}
