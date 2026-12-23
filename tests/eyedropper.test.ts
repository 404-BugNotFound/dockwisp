import assert from "node:assert/strict";
import test from "node:test";
import {
  clampColor,
  colorFormats,
  normalizeColorFormatKey,
  parseHex,
  readableTextColor,
  relativeLuminance,
  toHex,
  toHsl,
} from "../src/core/color-format";
import {
  BUBBLE_GAP,
  BUBBLE_SIZE,
  COPIED_SIZE,
  DEFAULT_EYEDROPPER_ZOOM,
  displayAtPhysical,
  framePixel,
  isEyedropperFrame,
  nextZoom,
  normalizeZoom,
  physicalToDip,
  placeBubble,
  sampleRect,
  sampleSizeForZoom,
  type DisplayLayout,
} from "../src/core/eyedropper-geometry";

// The test machine's layout: 1920x1080 physical at 125 % = 1536x864 DIP.
const PRIMARY: DisplayLayout = {
  bounds: { x: 0, y: 0, width: 1536, height: 864 },
  workArea: { x: 0, y: 0, width: 1536, height: 824 },
  nativeOrigin: { x: 0, y: 0 },
  scaleFactor: 1.25,
};
// A 100 % monitor to the left, at negative coordinates.
const LEFT: DisplayLayout = {
  bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
  workArea: { x: -1920, y: 0, width: 1920, height: 1040 },
  nativeOrigin: { x: -1920, y: 0 },
  scaleFactor: 1,
};

test("zoom steps and sample sizes", () => {
  assert.equal(DEFAULT_EYEDROPPER_ZOOM, 10);
  assert.equal(normalizeZoom(7), 10);
  assert.equal(normalizeZoom(15), 15);
  assert.deepEqual([5, 10, 15].map(sampleSizeForZoom), [31, 15, 11]);
  assert.equal(sampleSizeForZoom(3), 15);
  for (const zoom of [5, 10, 15]) assert.equal(sampleSizeForZoom(zoom) % 2, 1);
  assert.equal(nextZoom(10, 120), 15);
  assert.equal(nextZoom(15, 120), 15);
  assert.equal(nextZoom(10, -120), 5);
  assert.equal(nextZoom(5, -120), 5);
  assert.equal(nextZoom(10, 0), 10);
});

test("sample rect is centered on the cursor pixel", () => {
  assert.deepEqual(sampleRect({ x: 100, y: 200 }, 10), { x: 93, y: 193, width: 15, height: 15 });
  assert.deepEqual(sampleRect({ x: 0, y: 0 }, 5), { x: -15, y: -15, width: 31, height: 31 });
  assert.deepEqual(sampleRect({ x: -1920, y: 5 }, 15), { x: -1925, y: 0, width: 11, height: 11 });
});

test("physical to DIP at 125 % and on a negative monitor", () => {
  assert.deepEqual(physicalToDip({ x: 1920, y: 1080 }, PRIMARY), { x: 1536, y: 864 });
  assert.deepEqual(physicalToDip({ x: 125, y: 250 }, PRIMARY), { x: 100, y: 200 });
  assert.deepEqual(physicalToDip({ x: -10, y: 30 }, LEFT), { x: -10, y: 30 });
  assert.equal(displayAtPhysical({ x: 1919, y: 1079 }, [LEFT, PRIMARY]), PRIMARY);
  assert.equal(displayAtPhysical({ x: 1920, y: 0 }, [LEFT, PRIMARY]), null);
  assert.equal(displayAtPhysical({ x: -1, y: 0 }, [LEFT, PRIMARY]), LEFT);
});

test("bubble goes below-right, flips near edges and stays in the work area", () => {
  const size = { width: 168, height: 236 };
  const normal = placeBubble({ x: 100, y: 100 }, size, PRIMARY.workArea);
  assert.deepEqual(normal, { x: 120, y: 120, flipX: false, flipY: false });

  const corner = placeBubble({ x: 1530, y: 820 }, size, PRIMARY.workArea);
  assert.equal(corner.flipX, true);
  assert.equal(corner.flipY, true);
  assert.equal(corner.x, 1530 - BUBBLE_GAP - 168);
  assert.equal(corner.y, 820 - BUBBLE_GAP - 236);

  // Right edge only: flips horizontally, keeps below.
  const right = placeBubble({ x: 1450, y: 100 }, size, PRIMARY.workArea);
  assert.deepEqual([right.flipX, right.flipY], [true, false]);

  // Negative-coordinate monitor.
  const left = placeBubble({ x: -1910, y: 1030 }, size, LEFT.workArea);
  assert.ok(left.x >= LEFT.workArea.x && left.x + size.width <= LEFT.workArea.x + LEFT.workArea.width);
  assert.ok(left.y >= 0 && left.y + size.height <= 1040);

  // Bubble never covers the cursor when it fits on some side.
  for (const cursor of [{ x: 0, y: 0 }, { x: 1535, y: 823 }, { x: 768, y: 412 }, { x: 1535, y: 0 }, { x: 0, y: 823 }]) {
    const spot = placeBubble(cursor, size, PRIMARY.workArea);
    const covers =
      cursor.x >= spot.x - BUBBLE_GAP + 1 &&
      cursor.x < spot.x + size.width + BUBBLE_GAP - 1 &&
      cursor.y >= spot.y - BUBBLE_GAP + 1 &&
      cursor.y < spot.y + size.height + BUBBLE_GAP - 1;
    assert.equal(covers, false, `bubble covers cursor at ${cursor.x},${cursor.y}`);
    assert.ok(spot.x >= 0 && spot.x + size.width <= 1536);
    assert.ok(spot.y >= 0 && spot.y + size.height <= 824);
  }

  // A work area smaller than the bubble pins it to the top-left corner.
  assert.deepEqual(placeBubble({ x: 10, y: 10 }, size, { x: 0, y: 0, width: 100, height: 100 }), {
    x: 0,
    y: 0,
    flipX: true,
    flipY: true,
  });
});

// Bubble vs. sample square on a physical screen. The bubble is not excluded
// from capture, so the largest sample square must never reach it. Window
// bounds go DIP -> physical by the enclosing rect (origin floored, far edge
// ceiled), the pessimistic rounding.
const SCALES = [1, 1.25, 1.5, 1.75, 2];
const MIN_CLEARANCE_PX = 3;

function clearanceAt(scale: number, cursor: { x: number; y: number }, zoom: number, size: { width: number; height: number }) {
  const physical = { width: 1920 * (scale >= 2 ? 2 : 1), height: 1080 * (scale >= 2 ? 2 : 1) };
  const bounds = { x: 0, y: 0, width: Math.round(physical.width / scale), height: Math.round(physical.height / scale) };
  const display: DisplayLayout = {
    bounds,
    workArea: { x: 0, y: 0, width: bounds.width, height: bounds.height - 40 },
    nativeOrigin: { x: 0, y: 0 },
    scaleFactor: scale,
  };
  const spot = placeBubble(physicalToDip(cursor, display), size, display.workArea);
  const bubble = {
    left: Math.floor(spot.x * scale),
    top: Math.floor(spot.y * scale),
    right: Math.ceil((spot.x + size.width) * scale),
    bottom: Math.ceil((spot.y + size.height) * scale),
  };
  const rect = sampleRect(cursor, zoom);
  const sample = { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height };
  // Separation along the axis that keeps them apart (negative = overlap).
  const dx = Math.max(bubble.left - sample.right, sample.left - bubble.right);
  const dy = Math.max(bubble.top - sample.bottom, sample.top - bubble.bottom);
  return { clearance: Math.max(dx, dy), flip: `${spot.flipX ? "L" : "R"}${spot.flipY ? "U" : "D"}`, physical };
}

test("sample square never reaches the bubble at 100-200 % in any flip direction", (t) => {
  // 5x samples the largest square (31x31); the other zooms sample inside it.
  assert.equal(Math.max(...[5, 10, 15].map(sampleSizeForZoom)), sampleSizeForZoom(5));
  for (const scale of SCALES) {
    const { physical } = clearanceAt(scale, { x: 0, y: 0 }, 5, BUBBLE_SIZE);
    // Every pixel within 320 px of an edge (where flips and clamping happen),
    // a coarse grid in between.
    const along = (length: number) => {
      const values = new Set<number>();
      for (let v = 0; v < length; v += 17) values.add(v);
      for (let v = 0; v < 320; v += 1) {
        values.add(v);
        values.add(length - 1 - v);
      }
      return [...values];
    };
    const xs = along(physical.width);
    const ys = along(physical.height);
    const minimum: Record<string, number> = {};
    for (const size of [BUBBLE_SIZE, COPIED_SIZE]) {
      for (const x of xs) {
        for (const y of ys) {
          const { clearance, flip } = clearanceAt(scale, { x, y }, 5, size);
          if (size === BUBBLE_SIZE) minimum[flip] = Math.min(minimum[flip] ?? Infinity, clearance);
          if (clearance < MIN_CLEARANCE_PX) {
            assert.fail(`scale ${scale} cursor ${x},${y} (${flip}): ${clearance}px between sample and bubble`);
          }
        }
      }
    }
    assert.deepEqual(Object.keys(minimum).sort(), ["LD", "LU", "RD", "RU"], `scale ${scale} covers all four flips`);
    t.diagnostic(`scale ${scale * 100}% min clearance (px): ${JSON.stringify(minimum)}`);
  }
});

test("frame validation and pixel lookup", () => {
  const size = 15;
  const pixels = Array.from({ length: size * size }, (_, index) => (index === 112 ? "FF7A45" : "000000")).join("");
  const frame = { x: 1, y: 2, zoom: 10, size, r: 255, g: 122, b: 69, pixels };
  assert.equal(isEyedropperFrame(frame), true);
  assert.deepEqual(framePixel(frame, 7, 7), { r: 255, g: 122, b: 69 });
  assert.deepEqual(framePixel(frame, 0, 0), { r: 0, g: 0, b: 0 });
  assert.equal(isEyedropperFrame({ ...frame, size: 11 }), false);
  assert.equal(isEyedropperFrame({ ...frame, pixels: pixels.slice(6) }), false);
  assert.equal(isEyedropperFrame({ ...frame, pixels: pixels.replace("FF7A45", "ff7a45") }), false);
  assert.equal(isEyedropperFrame({ ...frame, r: 256 }), false);
  assert.equal(isEyedropperFrame(null), false);
});

test("color format edges", () => {
  assert.deepEqual(colorFormats({ r: 0, g: 0, b: 0 }), { hex: "#000000", rgb: "rgb(0, 0, 0)", hsl: "hsl(0, 0%, 0%)" });
  assert.deepEqual(colorFormats({ r: 255, g: 255, b: 255 }), {
    hex: "#FFFFFF",
    rgb: "rgb(255, 255, 255)",
    hsl: "hsl(0, 0%, 100%)",
  });
  assert.equal(colorFormats({ r: 255, g: 122, b: 69 }).hsl, "hsl(17, 100%, 64%)");
  assert.equal(toHex({ r: 1, g: 2, b: 3 }), "#010203");
  assert.deepEqual(toHsl({ r: 255, g: 0, b: 1 }), { h: 0, s: 100, l: 50 });
  assert.deepEqual(toHsl({ r: 0, g: 0, b: 255 }), { h: 240, s: 100, l: 50 });
  assert.deepEqual(clampColor({ r: -5, g: 300, b: "12.6" }), { r: 0, g: 255, b: 13 });
  assert.deepEqual(clampColor({}), { r: 0, g: 0, b: 0 });
  assert.deepEqual(parseHex("#ff7a45"), { r: 255, g: 122, b: 69 });
  assert.deepEqual(parseHex(" 1F8A5B "), { r: 31, g: 138, b: 91 });
  assert.equal(parseHex("#fff"), null);
  assert.equal(parseHex("#GG0000"), null);
  assert.equal(normalizeColorFormatKey("rgb"), "rgb");
  assert.equal(normalizeColorFormatKey("cmyk"), "hex");
  assert.equal(normalizeColorFormatKey(undefined), "hex");
});

test("text on a swatch picks the higher contrast", () => {
  assert.equal(relativeLuminance({ r: 0, g: 0, b: 0 }), 0);
  assert.equal(Math.round(relativeLuminance({ r: 255, g: 255, b: 255 }) * 1000), 1000);
  assert.equal(readableTextColor({ r: 255, g: 255, b: 255 }), "black");
  assert.equal(readableTextColor({ r: 0, g: 0, b: 0 }), "white");
  assert.equal(readableTextColor({ r: 255, g: 122, b: 69 }), "black");
  assert.equal(readableTextColor({ r: 47, g: 93, b: 138 }), "white");
  assert.equal(readableTextColor({ r: 255, g: 255, b: 0 }), "black");
  assert.equal(readableTextColor({ r: 0, g: 0, b: 255 }), "white");
});
