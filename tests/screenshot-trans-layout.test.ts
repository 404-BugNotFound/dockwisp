import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

// Plain classic script loaded by the screenshot overlay; require it directly.
const TL = require(path.join(process.cwd(), "src/renderer/screenshot/trans-layout.js"));

type RGB = [number, number, number];

function makeImage(width: number, height: number, paint: (x: number, y: number) => RGB) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return data;
}

test("analyzeRegion finds tight ink bounds and text colour on a solid background", () => {
  const w = 60;
  const h = 24;
  const data = makeImage(w, h, (x, y) => {
    if (x >= 10 && x < 40 && y >= 6 && y < 18) return [20, 20, 20];
    return [250, 250, 250];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  assert.deepEqual(
    { x: a.ink.x, y: a.ink.y, width: a.ink.width, height: a.ink.height },
    { x: 10, y: 6, width: 30, height: 12 },
  );
  assert.deepEqual(a.fg, [20, 20, 20]);
  assert.ok(Math.abs(a.bgGlobal[0] - 250) < 2);
});

test("analyzeRegion rejects a flat region without contrast", () => {
  const data = makeImage(20, 10, () => [255, 255, 255]);
  assert.equal(TL.analyzeRegion(data, 20, 10), null);
});

test("buildPatch reconstructs a vertical gradient instead of a flat fill", () => {
  const w = 50;
  const h = 30;
  const data = makeImage(w, h, (x, y) => {
    if (x >= 12 && x < 38 && y >= 10 && y < 20) return [10, 10, 10];
    const v = Math.round(255 - (y / (h - 1)) * 100);
    return [v, v, v];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  const patch = TL.buildPatch(a, { expandX: 1, expandY: 1 });
  assert.ok(patch);
  const at = (px: number, py: number) => {
    const x = px - patch.x;
    const y = py - patch.y;
    const i = (y * patch.width + x) * 4;
    return [patch.data[i], patch.data[i + 1], patch.data[i + 2]];
  };
  const top = at(25, 10);
  const bottom = at(25, 19);
  assert.ok(top[0] > bottom[0] + 20, `expected gradient inside patch, got ${top} -> ${bottom}`);
  // Patch covers the ink box plus 1px on each side.
  assert.equal(patch.x, 11);
  assert.equal(patch.y, 9);
  assert.equal(patch.width, 28);
  assert.equal(patch.height, 12);
});

test("buildPatch only repaints pixels near ink so photo backgrounds survive", () => {
  const w = 80;
  const h = 20;
  const data = makeImage(w, h, (x, y) => {
    if (y >= 6 && y < 14 && ((x >= 5 && x < 15) || (x >= 65 && x < 75))) return [0, 0, 0];
    return [200, 120, 60];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  const patch = TL.buildPatch(a, { expandX: 1, expandY: 1 });
  assert.ok(patch);
  const alphaAt = (px: number, py: number) => {
    const x = px - patch.x;
    const y = py - patch.y;
    return patch.data[(y * patch.width + x) * 4 + 3];
  };
  assert.equal(alphaAt(10, 10), 255);
  assert.equal(alphaAt(40, 10), 0);
  assert.equal(alphaAt(70, 10), 255);
});

test("sliceAnalysis keeps only the requested column range", () => {
  const w = 60;
  const h = 20;
  const data = makeImage(w, h, (x, y) => {
    if (y >= 5 && y < 15 && ((x >= 5 && x < 20) || (x >= 30 && x < 50))) return [0, 0, 0];
    return [255, 255, 255];
  });
  const line = TL.analyzeRegion(data, w, h);
  assert.ok(line);
  const left = TL.sliceAnalysis(line, 0, 25);
  assert.ok(left);
  assert.equal(left.ink.x, 5);
  assert.equal(left.ink.width, 15);
  const right = TL.sliceAnalysis(line, 25, 60);
  assert.ok(right);
  assert.equal(right.ink.x, 5);
  assert.equal(right.ink.width, 20);
});

test("solveFontSize matches measured ink height and falls back when there is no ink", () => {
  // 22px font with a 0.75 ink ratio (caps-only line) renders 16.5px of ink.
  const caps = TL.solveFontSize(16.5, 0.75, 26.5);
  assert.ok(Math.abs(caps - 22) < 0.01, `got ${caps}`);
  // Mixed CJK line: ink 25px at ratio 1.1 -> ~22.7px.
  const mixed = TL.solveFontSize(25, 1.1, 26.5);
  assert.ok(Math.abs(mixed - 22.73) < 0.05, `got ${mixed}`);
  // No usable ink -> calibrated box ratio.
  const fallback = TL.solveFontSize(0, 0.8, 20);
  assert.ok(Math.abs(fallback - 17.2) < 0.01, `got ${fallback}`);
});

test("wrapText keeps closing punctuation on the previous line", () => {
  // 4 chars per line at size 10 -> "abcd", then "。" would overflow; it hangs.
  const measure = (text: string, px: number) => text.length * px;
  const lines = TL.wrapText("abcd。efgh", 40, 10, measure);
  assert.deepEqual(lines, ["abcd。", "efgh"]);
});

test("fitSingleLine shrinks to fit one line and never wraps", () => {
  const measure = (text: string, px: number) => text.length * px;
  const exact = TL.fitSingleLine("abcd", 40, 10, 5, measure);
  assert.equal(exact.fontPx, 10);
  assert.deepEqual(exact.lines, ["abcd"]);
  const shrunk = TL.fitSingleLine("abcdefgh", 40, 10, 5, measure);
  assert.equal(shrunk.fontPx, 5);
  assert.deepEqual(shrunk.lines, ["abcdefgh"]);
});

test("fitText keeps the source font size when it fits, shrinks only as needed", () => {
  // Fixed 10px per char at size 10 -> 1px per char per px of font size.
  const measure = (text: string, px: number) => text.length * px;
  const exact = TL.fitText("abcd", 40, 1, 10, 6, measure);
  assert.equal(exact.fontPx, 10);
  assert.deepEqual(exact.lines, ["abcd"]);

  const shrunk = TL.fitText("abcdefgh", 40, 1, 10, 6, measure);
  assert.equal(shrunk.fontPx, 6);
  assert.equal(shrunk.lines.length, 2);

  const wrapped = TL.fitText("abcdefgh", 40, 2, 10, 6, measure);
  assert.equal(wrapped.fontPx, 10);
  assert.deepEqual(wrapped.lines, ["abcd", "efgh"]);
});

test("alignmentOf detects left, center and right aligned blocks", () => {
  const left = TL.alignmentOf(
    [
      { x: 10, w: 100 },
      { x: 10, w: 60 },
    ],
    6,
  );
  assert.equal(left, "left");
  const center = TL.alignmentOf(
    [
      { x: 40, w: 100 },
      { x: 60, w: 60 },
    ],
    6,
  );
  assert.equal(center, "center");
  const right = TL.alignmentOf(
    [
      { x: 40, w: 100 },
      { x: 80, w: 60 },
    ],
    6,
  );
  assert.equal(right, "right");
  const messy = TL.alignmentOf(
    [
      { x: 10, w: 40 },
      { x: 90, w: 30 },
    ],
    6,
  );
  assert.equal(messy, "left");
});

test("locateItemSpans maps item texts back to character offsets", () => {
  const spans = TL.locateItemSpans("设置Settings已保存", [
    { text: "设置", box: { x: 0, y: 0, width: 30, height: 10 } },
    { text: "Settings", box: { x: 30, y: 0, width: 50, height: 10 } },
    { text: "已保存", box: { x: 80, y: 0, width: 30, height: 10 } },
  ]);
  assert.ok(spans);
  assert.deepEqual(
    spans.map((s: { start: number; end: number }) => [s.start, s.end]),
    [
      [0, 2],
      [2, 10],
      [10, 13],
    ],
  );
  assert.equal(
    TL.locateItemSpans("设置Settings", [{ text: "其他", box: {} }]),
    null,
  );
});

test("blankRuns and snapBoundary find word gaps and respect the snap range", () => {
  const colInk = [1, 1, 0, 0, 0, 1, 1, 1, 0, 1];
  const gaps = TL.blankRuns(colInk, 0, colInk.length);
  assert.deepEqual(gaps, [
    { start: 2, end: 5 },
    { start: 8, end: 9 },
  ]);
  assert.equal(TL.snapBoundary(3.2, [3.5, 8.5], 2), 3.5);
  assert.equal(TL.snapBoundary(6, [3.5, 8.5], 1), 6);
});

test("coverageOfAlpha measures half-contrast pixel density inside the ink box", () => {
  const w = 10;
  const h = 10;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 2; y < 8; y++) {
    for (let x = 2; x < 8; x++) {
      const i = (y * w + x) * 4;
      // Checkerboard: half of the 6x6 ink box is opaque, the rest is below
      // the half-contrast cutoff and does not count as ink.
      data[i + 3] = (x + y) % 2 === 0 ? 255 : 40;
    }
  }
  const cov = TL.coverageOfAlpha(data, w, h);
  assert.ok(Math.abs(cov - 0.5) < 0.01, `got ${cov}`);
});

test("fitText and fitSingleLine flag overflow when minFontPx still does not fit", () => {
  const measure = (text: string, px: number) => text.length * px;
  const fits = TL.fitText("abcdefgh", 40, 2, 10, 6, measure);
  assert.equal(fits.overflow, false);
  // At 6px the 10-char string is 60px wide; 20px only holds 3 chars per line,
  // so a single line cannot fit even at the minimum size.
  const over = TL.fitText("abcdefghij", 20, 1, 6, 6, measure);
  assert.equal(over.overflow, true);
  assert.equal(over.fontPx, 6);
  assert.ok(over.lines.length > 1);

  const single = TL.fitSingleLine("abcdefgh", 20, 10, 5, measure);
  assert.equal(single.overflow, true);
  assert.equal(single.fontPx, 5);
  assert.deepEqual(single.lines, ["abcdefgh"]);
});

test("analyzeRegion takes text colour from the most contrasting core pixels", () => {
  const w = 80;
  const h = 24;
  const centers = [12, 24, 36, 48, 60];
  const data = makeImage(w, h, (x, y) => {
    if (y < 6 || y >= 18) return [250, 250, 250];
    for (const cx of centers) {
      const d = Math.abs(x - cx);
      if (d === 0) return [20, 20, 20];
      if (d <= 2) return [70, 70, 70];
    }
    return [250, 250, 250];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  // Core strokes are ~20% of the strong pixels; a mean over all strong pixels
  // would be pulled towards the [70,70,70] halo.
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a.fg[i] - 20) <= 4, `fg=${a.fg}`);
  }
});

test("analyzeRegion models textured backgrounds per column instead of across the row", () => {
  const w = 120;
  const h = 36;
  const bg = (x: number, y: number): RGB => {
    // Vertical stripes: horizontal left/right interpolation would smear them.
    const stripe = x % 2 === 0 ? 80 : 170;
    const v = Math.round((y / (h - 1)) * 20);
    return [stripe + v, stripe + v, stripe + v];
  };
  const data = makeImage(w, h, (x, y) => {
    if (y >= 12 && y < 24 && x >= 20 && x < 100) return [10, 10, 10];
    return bg(x, y);
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  assert.equal(a.bgRowMode, false);
  let sum = 0;
  let maxErr = 0;
  let count = 0;
  for (let y = 12; y < 24; y++) {
    for (let x = 20; x < 100; x++) {
      const got = TL.bgAtOf(a, x, y);
      const want = bg(x, y);
      const e = Math.abs(got[0] - want[0]);
      sum += e;
      if (e > maxErr) maxErr = e;
      count++;
    }
  }
  assert.ok(maxErr <= 6, `maxErr=${maxErr}`);
  assert.ok(sum / count < 3, `meanErr=${sum / count}`);
});

test("buildPatch erases faint antialiasing outside the refined ink mask", () => {
  const w = 60;
  const h = 24;
  const isCore = (x: number, y: number) => x >= 20 && x < 40 && y >= 8 && y < 16;
  const isFringe = (x: number, y: number) =>
    y >= 7 && y < 17 && x >= 19 && x < 41 && !isCore(x, y);
  const data = makeImage(w, h, (x, y) => {
    if (isCore(x, y)) return [20, 20, 20];
    if (isFringe(x, y)) return [230, 230, 230];
    return [250, 250, 250];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  const fringeIdx = 10 * w + 19;
  assert.equal(a.mask[fringeIdx], 0, "faint fringe stays out of the refined mask");
  assert.equal(a.eraseMask[fringeIdx], 1, "faint fringe is captured by the erase mask");
  const patch = TL.buildPatch(a, { expandX: 1, expandY: 1 });
  assert.ok(patch);
  const i = ((10 - patch.y) * patch.width + (19 - patch.x)) * 4;
  assert.equal(patch.data[i + 3], 255);
  assert.ok(Math.abs(patch.data[i] - 250) <= 2, `bg=${patch.data[i]}`);
});

test("buildPatch honours clipY bounds so neighbouring lines stay untouched", () => {
  const w = 60;
  const h = 30;
  const data = makeImage(w, h, (x, y) => {
    if (x >= 15 && x < 45 && ((y >= 4 && y < 10) || (y >= 16 && y < 22))) {
      return [10, 10, 10];
    }
    return [255, 255, 255];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  const patch = TL.buildPatch(a, { expandX: 1, expandY: 1, clipY1: 13 });
  assert.ok(patch);
  assert.ok(patch.y + patch.height <= 13, `patch bottom=${patch.y + patch.height}`);
  // The top line is still repainted.
  const topIdx = ((6 - patch.y) * patch.width + (20 - patch.x)) * 4;
  assert.equal(patch.data[topIdx + 3], 255);
});

test("buildPatch skips protected pixels (neighbour ink in a shared row)", () => {
  const w = 60;
  const h = 30;
  const data = makeImage(w, h, (x, y) => {
    if (x >= 15 && x < 45 && ((y >= 4 && y < 10) || (y >= 16 && y < 22))) {
      return [10, 10, 10];
    }
    return [255, 255, 255];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  const protect = new Uint8Array(a.width * a.height);
  for (let y = 0; y < a.height; y++) {
    for (let x = 30; x < a.width; x++) protect[y * a.width + x] = 1;
  }
  const patch = TL.buildPatch(a, { expandX: 1, expandY: 1, protect });
  assert.ok(patch);
  const protectedIdx = ((6 - patch.y) * patch.width + (38 - patch.x)) * 4;
  const freeIdx = ((6 - patch.y) * patch.width + (20 - patch.x)) * 4;
  assert.equal(patch.data[protectedIdx + 3], 0, "protected pixel stays transparent");
  assert.equal(patch.data[freeIdx + 3], 255, "unprotected ink is repainted");
});

test("sliceAnalysis recomputes coverageStrong from strong pixels only", () => {
  const w = 60;
  const h = 20;
  const data = makeImage(w, h, (x, y) => {
    if (y >= 5 && y < 15 && x >= 10 && x < 40) {
      return (x + y) % 2 === 0 ? [0, 0, 0] : [140, 140, 140];
    }
    return [255, 255, 255];
  });
  const line = TL.analyzeRegion(data, w, h);
  assert.ok(line);
  assert.ok(line.coverage > 0.9, `coverage=${line.coverage}`);
  assert.ok(Math.abs(line.coverageStrong - 0.5) < 0.08, `strong=${line.coverageStrong}`);
  const left = TL.sliceAnalysis(line, 10, 25);
  assert.ok(left);
  let strong = 0;
  let ink = 0;
  for (let y = 0; y < left.height; y++) {
    for (let x = 0; x < left.width; x++) {
      if (left.mask[y * left.width + x]) ink++;
      if (left.strongMask[y * left.width + x]) strong++;
    }
  }
  const area = left.ink.width * left.ink.height;
  assert.ok(Math.abs(left.coverageStrong - strong / area) < 1e-9);
  assert.ok(strong > 0 && strong < ink);
});

test("analyzeRegion uses an explicit background palette on textured regions", () => {
  const w = 100;
  const h = 28;
  const bg = (x: number): RGB => (x % 4 < 2 ? [70, 70, 70] : [190, 190, 190]);
  const data = makeImage(w, h, (x, y) => {
    if (x >= 20 && x < 80 && y >= 8 && y < 20) return [10, 10, 10];
    return bg(x);
  });
  const a = TL.analyzeRegion(data, w, h, {
    textured: true,
    palette: [
      [70, 70, 70],
      [190, 190, 190],
    ],
  });
  assert.ok(a);
  assert.equal(a.textured, true);
  assert.equal(a.bgCoef, null, "palette mode skips the smooth polynomial fit");
  assert.deepEqual(
    { x: a.ink.x, y: a.ink.y, width: a.ink.width, height: a.ink.height },
    { x: 20, y: 8, width: 60, height: 12 },
  );
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a.fg[i] - 10) <= 4, `fg=${a.fg}`);
  }
});

test("analyzeRegion palette mode samples the outer ring when no palette is passed", () => {
  const w = 100;
  const h = 28;
  const data = makeImage(w, h, (x, y) => {
    if (x >= 20 && x < 80 && y >= 8 && y < 20) return [10, 10, 10];
    return x % 4 < 2 ? [70, 70, 70] : [190, 190, 190];
  });
  const a = TL.analyzeRegion(data, w, h, { textured: true });
  assert.ok(a);
  assert.equal(a.textured, true);
  assert.deepEqual(
    { x: a.ink.x, y: a.ink.y, width: a.ink.width, height: a.ink.height },
    { x: 20, y: 8, width: 60, height: 12 },
  );
  assert.ok(Math.abs(a.fg[0] - 10) <= 4, `fg=${a.fg}`);
  // Ring samples are only the two stripe colours, so the median is their average.
  assert.ok(Math.abs(a.bgGlobal[0] - 130) <= 8, `bgGlobal=${a.bgGlobal}`);
});

test("analyzeRegion does not pollute the palette when a tight box clips glyphs", () => {
  const w = 82;
  const h = 14;
  const data = makeImage(w, h, (x, y) => {
    if (y >= 1 && y < 13 && x >= 2 && x < 80) return [32, 32, 32];
    return [255, 255, 255];
  });
  // The bottom row carries glyph ink so texScore flags the region as textured,
  // but without an explicit textured option the outer ring must not become a
  // palette (otherwise the ink colour itself would be treated as background).
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  assert.equal(a.textured, true);
  assert.deepEqual(a.fg, [32, 32, 32]);
  assert.ok(a.bgCoef, "smooth model is still fitted");
  assert.ok(Math.abs(a.bgGlobal[0] - 255) < 2, `bgGlobal=${a.bgGlobal}`);
  const patch = TL.buildPatch(a, { expandX: 1, expandY: 1 });
  assert.ok(patch);
  const i = ((1 - patch.y) * patch.width + (0 - patch.x)) * 4;
  if (i >= 0 && i + 3 < patch.data.length) {
    assert.ok(patch.data[i] > 240, `background patch=${patch.data[i]}`);
  }
});

test("bgAtOf clamps polynomial extrapolation outside the sampled rows", () => {
  const w = 40;
  const h = 30;
  const data = makeImage(w, h, (x, y) => {
    if (x >= 10 && x < 30 && y >= 12 && y < 20) return [10, 10, 10];
    const v = Math.round(200 + (y / (h - 1)) * 40);
    return [v, v, v];
  });
  const a = TL.analyzeRegion(data, w, h);
  assert.ok(a);
  const near = TL.bgAtOf(a, 20, h - 1);
  const far = TL.bgAtOf(a, 20, 4000);
  assert.ok(Math.abs(far[0] - near[0]) < 3, `far=${far} near=${near}`);
  assert.ok(far[0] <= 250, `far=${far}`);
});
