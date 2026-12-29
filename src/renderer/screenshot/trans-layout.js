/* eslint-disable */
/**
 * Pure pixel/layout helpers for in-place screenshot translation.
 *
 * Loaded as a classic script before app.js in the screenshot overlay, and
 * requireable from Node tests (`module.exports`). No DOM access here: canvas
 * measurement is passed in as callbacks so every decision stays testable.
 */
(function (root) {
  "use strict";

  const CJK_RE =
    /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7a3]/;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function colorDist(a, b) {
    return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  }

  function rgbString(c) {
    return "rgb(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + ")";
  }

  function medianColor(samples) {
    if (!samples || samples.length === 0) return [255, 255, 255];
    const n = samples.length;
    const r = new Array(n);
    const g = new Array(n);
    const b = new Array(n);
    for (let i = 0; i < n; i++) {
      const s = samples[i];
      r[i] = s[0];
      g[i] = s[1];
      b[i] = s[2];
    }
    r.sort((x, y) => x - y);
    g.sort((x, y) => x - y);
    b.sort((x, y) => x - y);
    const m = n >> 1;
    if (n % 2 === 1) return [r[m], g[m], b[m]];
    return [(r[m - 1] + r[m]) / 2, (g[m - 1] + g[m]) / 2, (b[m - 1] + b[m]) / 2];
  }

  function fillMissing(arr, fallback) {
    const out = arr.slice();
    let last = null;
    for (let i = 0; i < out.length; i++) {
      if (out[i]) last = out[i];
      else if (last) out[i] = last;
    }
    last = null;
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i]) last = out[i];
      else if (last) out[i] = last;
    }
    for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = fallback;
    return out;
  }

  /**
   * Analyze one line region (RGBA pixels) to recover:
   * - tight glyph ink bounds (OCR boxes include padding/descender space),
   * - robust text colour (median of the most contrasting core pixels),
   * - per-column background model sampled from the rows just above/below the
   *   region, linearly interpolated vertically when painting. This tracks
   *   gradients and local photo colours without smearing textured backgrounds
   *   horizontally across the whole line,
   * - erase mask (ink plus faint antialiasing on the bg -> fg blend line),
   * - ink coverage / stroke ratio hints for bold detection.
   *
   * Returns null when the region has no contrast at all.
   */
  function analyzeRegion(data, width, height, opts) {
    const n = width * height;
    if (!data || n <= 0) return null;
    const options = opts && typeof opts === "object" ? opts : {};

    const px = (x, y) => {
      const p = (y * width + x) * 4;
      return [data[p], data[p + 1], data[p + 2]];
    };

    function boundsOf(mask) {
      let left = width;
      let right = -1;
      let top = height;
      let bottom = -1;
      let count = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!mask[y * width + x]) continue;
          count++;
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
      if (right < 0) return null;
      return { left, top, right, bottom, count };
    }

    // ---- Background model ----
    // Tight OCR boxes (padX/padY = 0) put glyph antialiasing into the outermost
    // rows of the region and neighbouring lines can bleed into the border.
    // Sample the outermost rows only, reject samples that jump far from their
    // horizontal neighbourhood (glyph strokes, neighbour ink), locate the ink
    // box, then refit a per-column polynomial from rows strictly outside it.
    // High-frequency textures are flagged so callers avoid smooth repainting.
    const medAbsDiffRow = (y1, y2, horizontal) => {
      const arr = [];
      for (let x = 0; x + (horizontal ? 1 : 0) < width; x++) {
        const a = px(x, y1);
        const b = horizontal ? px(x + 1, y1) : px(x, y2);
        arr.push(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]));
      }
      arr.sort((p, q) => p - q);
      return arr.length ? arr[arr.length >> 1] : 0;
    };
    let texScore = 0;
    if (width >= 4) {
      texScore = Math.max(texScore, medAbsDiffRow(0, 0, true));
      if (height >= 2) {
        texScore = Math.max(texScore, medAbsDiffRow(height - 1, 0, true));
        texScore = Math.max(texScore, medAbsDiffRow(0, 1, false));
        texScore = Math.max(texScore, medAbsDiffRow(height - 2, height - 1, false));
      }
    }
    const textured = options.textured === true || texScore > 24;
    // 高纹理背景（条纹/棋盘/噪点）：中值/多项式背景模型会失效，改用背景色板。
    // 色板由调用方在框外环带采样后显式传入（options.textured === true）；没有传入
    // 色板时退回到区域外圈像素。仅靠区域内部 texScore 判定的纹理（例如紧框
    // 区域边缘正好切到字形底部）仍走原来的逐列模型，避免把墨迹色混进色板。
    const paletteMode = options.textured === true;
    let palette = null;
    if (paletteMode) {
      if (Array.isArray(options.palette) && options.palette.length) {
        palette = [];
        for (const c of options.palette) {
          if (Array.isArray(c) && c.length >= 3) palette.push([c[0], c[1], c[2]]);
        }
        if (!palette.length) palette = null;
      }
    }
    if (paletteMode && !palette) {
      const bins = new Map();
      const addPx = (x, y) => {
        const c = px(x, y);
        const k = ((c[0] >> 2) << 12) | ((c[1] >> 2) << 6) | (c[2] >> 2);
        let b = bins.get(k);
        if (!b) {
          b = { r: 0, g: 0, b: 0, n: 0 };
          bins.set(k, b);
        }
        b.r += c[0];
        b.g += c[1];
        b.b += c[2];
        b.n++;
      };
      for (let x = 0; x < width; x++) {
        addPx(x, 0);
        addPx(x, height - 1);
        if (height > 2) {
          addPx(x, 1);
          addPx(x, height - 2);
        }
      }
      for (let y = 0; y < height; y++) {
        addPx(0, y);
        addPx(width - 1, y);
        if (width > 2) {
          addPx(1, y);
          addPx(width - 2, y);
        }
      }
      palette = [];
      for (const b of bins.values()) palette.push([b.r / b.n, b.g / b.n, b.b / b.n]);
      if (palette.length > 512) palette = palette.slice(0, 512);
      if (!palette.length) palette = null;
    }
    const nearestCache = new Map();
    const paletteNearest = palette
      ? (c) => {
          const key = ((c[0] >> 1) << 16) | ((c[1] >> 1) << 8) | (c[2] >> 1);
          let hit = nearestCache.get(key);
          if (hit) return hit;
          let bi = 0;
          let bd = Infinity;
          for (let i = 0; i < palette.length; i++) {
            const p = palette[i];
            const d = Math.abs(c[0] - p[0]) + Math.abs(c[1] - p[1]) + Math.abs(c[2] - p[2]);
            if (d < bd) {
              bd = d;
              bi = i;
            }
          }
          hit = palette[bi];
          nearestCache.set(key, hit);
          return hit;
        }
      : null;
    const usePalette = paletteMode && !!paletteNearest;
    function cleanRow(y) {
      const out = new Array(width);
      for (let x = 0; x < width; x++) out[x] = px(x, y);
      // 整行同色（纯色背景）时中值滤波结果不变，直接返回，省去逐列窗口排序。
      let uniform = width > 0;
      const c0 = out[0];
      for (let x = 1; x < width && uniform; x++) {
        const c = out[x];
        if (c[0] !== c0[0] || c[1] !== c0[1] || c[2] !== c0[2]) uniform = false;
      }
      if (uniform || textured || width < 5) return out;
      const res = new Array(width);
      const R = 8;
      for (let x = 0; x < width; x++) {
        const win = [];
        for (let k = Math.max(0, x - R); k <= Math.min(width - 1, x + R); k++) win.push(out[k]);
        const med = medianColor(win);
        const c = out[x];
        const diff = Math.abs(c[0] - med[0]) + Math.abs(c[1] - med[1]) + Math.abs(c[2] - med[2]);
        res[x] = diff > 30 ? med : c;
      }
      return res;
    }
    const rowTop = cleanRow(0);
    const rowBot = cleanRow(height - 1);
    const lerpRows = (top, bot) => (x, y) => {
      const xi = clamp(Math.floor(x), 0, width - 1);
      const T = top[xi];
      const B = bot[xi];
      if (!T) return B || [255, 255, 255];
      if (!B || height <= 1) return T;
      const t = clamp(y / (height - 1), 0, 1);
      return [T[0] + (B[0] - T[0]) * t, T[1] + (B[1] - T[1]) * t, T[2] + (B[2] - T[2]) * t];
    };
    let bgAt = usePalette ? (x, y) => paletteNearest(px(x, y)) : lerpRows(rowTop, rowBot);
    const bgGlobal0 = usePalette ? medianColor(palette) : medianColor(rowTop.concat(rowBot));
    let maxDist0 = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bg = bgAt(x, y);
        const c = px(x, y);
        const d = Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]);
        if (d > maxDist0) maxDist0 = d;
      }
    }
    const fgT0 = Math.max(64, maxDist0 * 0.75);
    const strong0 = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bg = bgAt(x, y);
        const c = px(x, y);
        const d = Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]);
        if (d >= fgT0) strong0.push({ c, d });
      }
    }
    let fg0 = null;
    if (strong0.length) {
      strong0.sort((p, q) => q.d - p.d);
      fg0 = medianColor(
        strong0.slice(0, Math.max(1, Math.ceil(strong0.length * 0.15))).map((s) => s.c)
      );
    }
    if (!fg0) {
      const lum = 0.299 * bgGlobal0[0] + 0.587 * bgGlobal0[1] + 0.114 * bgGlobal0[2];
      fg0 = lum > 140 ? [20, 20, 20] : [245, 245, 245];
    }
    // Locate the ink box with the rough model so stage 2 can sample clean rows.
    const rough = new Uint8Array(n);
    let roughMax = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bg = bgAt(x, y);
        const p = (y * width + x) * 4;
        const d = Math.abs(data[p] - bg[0]) + Math.abs(data[p + 1] - bg[1]) + Math.abs(data[p + 2] - bg[2]);
        if (d > 40) {
          rough[y * width + x] = 1;
          if (d > roughMax) roughMax = d;
        }
      }
    }
    let bA = boundsOf(rough);
    if (!bA) return null;
    const roughT = Math.max(40, roughMax * 0.35);
    if (roughT > 40.5) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = y * width + x;
          if (!rough[idx]) continue;
          const bg = bgAt(x, y);
          const p = idx * 4;
          const d = Math.abs(data[p] - bg[0]) + Math.abs(data[p + 1] - bg[1]) + Math.abs(data[p + 2] - bg[2]);
          if (d < roughT) rough[idx] = 0;
        }
      }
      const rb = boundsOf(rough);
      if (rb) bA = rb;
    }

    // ---- Stage 2: per-column polynomial fit from rows outside the ink box ----
    const topAvail = bA.top;
    const botAvail = height - 1 - bA.bottom;
    const topK = topAvail >= 3 ? Math.min(3, topAvail - 1) : topAvail >= 1 ? 1 : 0;
    const botK = botAvail >= 3 ? Math.min(3, botAvail - 1) : botAvail >= 1 ? 1 : 0;
    const sampleYs = [];
    for (let k = 0; k < topK; k++) sampleYs.push(k);
    for (let k = 0; k < botK; k++) sampleYs.push(height - 1 - k);
    const uniqYs = Array.from(new Set(sampleYs)).sort((a, b) => a - b);
    const sampleRows = uniqYs.map((y) => cleanRow(y));
    let bgCoef = null;
    let bgRms = 0;
    let bgYMean = 0;
    let bgYScale = 1;
    let bgDeg = 0;
    let bgGlobal = bgGlobal0;
    if (!usePalette && uniqYs.length > 0) {
      const m = uniqYs.length;
      bgYMean = uniqYs.reduce((s, y) => s + y, 0) / m;
      bgYScale = Math.max(1, (uniqYs[m - 1] - uniqYs[0]) / 2);
      bgDeg = m >= 3 && topK > 0 && botK > 0 ? 2 : m >= 2 ? 1 : 0;
      // 纯色背景快检：所有采样行（清洗后）都是同一颜色时，逐列多项式拟合的结果
      // 恒为该常数，直接写等价系数，省去每列的高斯消元（结果与原拟合一致）。
      let solid = null;
      if (sampleRows.length > 0 && sampleRows[0].length > 0) {
        const sc = sampleRows[0][0];
        solid = sc || null;
        for (let r = 0; solid && r < sampleRows.length; r++) {
          const row = sampleRows[r];
          for (let x = 0; x < row.length; x++) {
            const c = row[x];
            if (!c || c[0] !== sc[0] || c[1] !== sc[1] || c[2] !== sc[2]) {
              solid = null;
              break;
            }
          }
        }
      }
      if (solid) {
        const cf = [solid[0], 0, 0, solid[1], 0, 0, solid[2], 0, 0];
        bgCoef = new Array(width);
        for (let x = 0; x < width; x++) bgCoef[x] = cf.slice();
        bgRms = 0;
        bgGlobal = [solid[0], solid[1], solid[2]];
        bgAt = () => [solid[0], solid[1], solid[2]];
      } else {
      const fitColumn = (xs) => {
        if (!xs.length) return null;
        const deg = xs.length >= 3 ? bgDeg : xs.length === 2 ? Math.min(1, bgDeg) : 0;
        const cn = deg + 1;
        const S = new Array(2 * deg + 1).fill(0);
        const B = [new Array(cn).fill(0), new Array(cn).fill(0), new Array(cn).fill(0)];
        for (const s of xs) {
          const t = (s.y - bgYMean) / bgYScale;
          const pw = [1, t, t * t];
          for (let k = 0; k <= 2 * deg; k++) S[k] += k === 0 ? 1 : k === 1 ? t : k === 2 ? t * t : k === 3 ? t * t * t : t * t * t * t;
          for (let ch = 0; ch < 3; ch++) {
            for (let i = 0; i < cn; i++) B[ch][i] += pw[i] * s.c[ch];
          }
        }
        const M = [];
        for (let i = 0; i < cn; i++) {
          M.push([]);
          for (let k = 0; k < cn; k++) M[i].push(S[i + k]);
        }
        const out = new Array(9).fill(0);
        for (let ch = 0; ch < 3; ch++) {
          const a = M.map((row, i) => row.concat([B[ch][i]]));
          let ok = true;
          for (let i = 0; i < cn; i++) {
            let piv = i;
            for (let r = i + 1; r < cn; r++) if (Math.abs(a[r][i]) > Math.abs(a[piv][i])) piv = r;
            if (Math.abs(a[piv][i]) < 1e-9) {
              ok = false;
              break;
            }
            const tmp = a[i];
            a[i] = a[piv];
            a[piv] = tmp;
            const dv = a[i][i];
            for (let c = i; c <= cn; c++) a[i][c] /= dv;
            for (let r = 0; r < cn; r++) {
              if (r === i) continue;
              const f = a[r][i];
              if (!f) continue;
              for (let c = i; c <= cn; c++) a[r][c] -= f * a[i][c];
            }
          }
          if (!ok) return null;
          for (let i = 0; i < cn; i++) out[ch * 3 + i] = a[i][cn];
        }
        return out;
      };
      const evalCoef = (cf, t) => [
        cf[0] + cf[1] * t + cf[2] * t * t,
        cf[3] + cf[4] * t + cf[5] * t * t,
        cf[6] + cf[7] * t + cf[8] * t * t,
      ];
      const rawCoefs = new Array(width).fill(null);
      const colSamples = new Array(width);
      for (let x = 0; x < width; x++) {
        const xs = [];
        for (let r = 0; r < sampleRows.length; r++) xs.push({ y: uniqYs[r], c: sampleRows[r][x] });
        colSamples[x] = xs;
        rawCoefs[x] = fitColumn(xs);
      }
      if (!textured) {
        for (let x = 0; x < width; x++) {
          const xs = colSamples[x];
          if (!xs || xs.length < 3 || !rawCoefs[x]) continue;
          let worst = -1;
          let worstErr = 0;
          for (let i = 0; i < xs.length; i++) {
            const t = (xs[i].y - bgYMean) / bgYScale;
            const pred = evalCoef(rawCoefs[x], t);
            const e =
              Math.abs(pred[0] - xs[i].c[0]) +
              Math.abs(pred[1] - xs[i].c[1]) +
              Math.abs(pred[2] - xs[i].c[2]);
            if (e > worstErr) {
              worstErr = e;
              worst = i;
            }
          }
          if (worst >= 0 && worstErr > 36) {
            const reduced = xs.filter((_, i) => i !== worst);
            const cf = fitColumn(reduced);
            if (cf) {
              colSamples[x] = reduced;
              rawCoefs[x] = cf;
            }
          }
        }
      }
      let sq = 0;
      let cnt = 0;
      for (let x = 0; x < width; x++) {
        const cf = rawCoefs[x];
        if (!cf) continue;
        for (const s of colSamples[x]) {
          const t = (s.y - bgYMean) / bgYScale;
          const pred = evalCoef(cf, t);
          for (let ch = 0; ch < 3; ch++) {
            const dv = pred[ch] - s.c[ch];
            sq += dv * dv;
            cnt++;
          }
        }
      }
      bgRms = cnt ? Math.sqrt(sq / cnt) : 0;
      let last = null;
      for (let x = 0; x < width; x++) {
        if (rawCoefs[x]) last = rawCoefs[x];
        else if (last) rawCoefs[x] = last;
      }
      last = null;
      for (let x = width - 1; x >= 0; x--) {
        if (rawCoefs[x]) last = rawCoefs[x];
        else if (last) rawCoefs[x] = last;
      }
      for (let x = 0; x < width; x++) {
        if (!rawCoefs[x]) {
          rawCoefs[x] = [bgGlobal0[0], 0, 0, bgGlobal0[1], 0, 0, bgGlobal0[2], 0, 0];
        }
      }
      bgCoef = rawCoefs;
      const allC = [];
      for (let x = 0; x < width; x++) for (const s of colSamples[x]) allC.push(s.c);
      if (allC.length) bgGlobal = medianColor(allC);
      bgAt = (x, y) => {
        const xi = clamp(Math.floor(x), 0, width - 1);
        const cf = bgCoef[xi];
        const t = (y - bgYMean) / bgYScale;
        return [
          cf[0] + cf[1] * t + cf[2] * t * t,
          cf[3] + cf[4] * t + cf[5] * t * t,
          cf[6] + cf[7] * t + cf[8] * t * t,
        ];
      };
      }
    }

    // Initial ink mask against the local background.
    const initial = new Uint8Array(n);
    let maxDist = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bg = bgAt(x, y);
        const p = (y * width + x) * 4;
        const d =
          Math.abs(data[p] - bg[0]) +
          Math.abs(data[p + 1] - bg[1]) +
          Math.abs(data[p + 2] - bg[2]);
        if (d > 40) {
          initial[y * width + x] = 1;
          if (d > maxDist) maxDist = d;
        }
      }
    }
    const b0 = boundsOf(initial);
    if (!b0) return null;

    // Photo / patterned backgrounds have low-contrast variation far from the
    // text colour; keep only pixels that reach a fraction of the peak contrast.
    const inkT = Math.max(40, maxDist * 0.35);
    const mask = new Uint8Array(n);
    if (inkT > 40.5) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = y * width + x;
          if (!initial[idx]) continue;
          const bg = bgAt(x, y);
          const p = idx * 4;
          const d =
            Math.abs(data[p] - bg[0]) +
            Math.abs(data[p + 1] - bg[1]) +
            Math.abs(data[p + 2] - bg[2]);
          if (d >= inkT) mask[idx] = 1;
        }
      }
    } else {
      mask.set(initial);
    }
    const b1 = boundsOf(mask);
    let useMask = b1 ? mask : initial;
    let b = b1 || b0;

    // Tight boxes overlap neighbouring lines: ink that bleeds into the region
    // from the top/bottom border is a thin foreign component. Drop it (and
    // remember it so the erase mask never swallows it).
    const foreign = new Uint8Array(n);
    {
      const comp = new Int32Array(n).fill(-1);
      const comps = [];
      const stack = [];
      for (let idx = 0; idx < n; idx++) {
        if (!useMask[idx] || comp[idx] >= 0) continue;
        const id = comps.length;
        let size = 0;
        let minY = height;
        let maxY = -1;
        let touches = false;
        stack.push(idx);
        comp[idx] = id;
        while (stack.length) {
          const cur = stack.pop();
          const cy = (cur / width) | 0;
          const cx = cur - cy * width;
          size++;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          if (cy === 0 || cy === height - 1) touches = true;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const yy = cy + dy;
              const xx = cx + dx;
              if (yy < 0 || yy >= height || xx < 0 || xx >= width) continue;
              const ni = yy * width + xx;
              if (useMask[ni] && comp[ni] < 0) {
                comp[ni] = id;
                stack.push(ni);
              }
            }
          }
        }
        comps.push({ id, size, height: maxY - minY + 1, touches });
      }
      if (comps.length > 1) {
        let maxSize = 0;
        for (const c of comps) if (c.size > maxSize) maxSize = c.size;
        let removed = false;
        for (const c of comps) {
          if (!c.touches || c.height > 4 || c.size >= maxSize) continue;
          removed = true;
          for (let idx = 0; idx < n; idx++) {
            if (comp[idx] === c.id) {
              foreign[idx] = 1;
              useMask[idx] = 0;
            }
          }
        }
        if (removed) {
          const fb = boundsOf(useMask);
          if (fb) b = fb;
          else {
            useMask = mask;
            b = b1 || b0;
            foreign.fill(0);
          }
        }
      }
    }

    // Foreground: median of the most contrasting core pixels. Averaging all
    // "strong" pixels would include antialiased blends and wash the colour out.
    const strongPixels = [];
    const fgT = Math.max(64, maxDist * 0.75);
    for (let y = b.top; y <= b.bottom; y++) {
      for (let x = b.left; x <= b.right; x++) {
        const idx = y * width + x;
        if (!useMask[idx]) continue;
        const bg = bgAt(x, y);
        const c = px(x, y);
        const d =
          Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]);
        if (d >= fgT) strongPixels.push({ c, d });
      }
    }
    let fg = null;
    if (strongPixels.length) {
      strongPixels.sort((p, q) => q.d - p.d);
      const coreN = Math.max(1, Math.ceil(strongPixels.length * 0.15));
      fg = medianColor(strongPixels.slice(0, coreN).map((s) => s.c));
    }
    if (!fg) {
      const lum = 0.299 * bgGlobal[0] + 0.587 * bgGlobal[1] + 0.114 * bgGlobal[2];
      fg = lum > 140 ? [20, 20, 20] : [245, 245, 245];
    }

    // Keep only pixels near the text colour: on photos/patterns, background
    // variation can pass the contrast threshold even though it is not ink.
    // Thin strokes rendered at partial coverage (e.g. 2px stems at 63% alpha)
    // sit on the bg -> fg blend line and must stay in the mask as well.
    const fgLimit = Math.max(70, colorDist(fg, bgGlobal) * 0.55);
    const refDir0 = fg[0] - bgGlobal[0];
    const refDir1 = fg[1] - bgGlobal[1];
    const refDir2 = fg[2] - bgGlobal[2];
    const refDirL2 = refDir0 * refDir0 + refDir1 * refDir1 + refDir2 * refDir2;
    const refDirLen = Math.sqrt(refDirL2);
    const refined = new Uint8Array(n);
    let refinedCount = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (!useMask[idx]) continue;
        const c = px(x, y);
        let keep = colorDist(c, fg) <= fgLimit;
        if (!keep && refDirL2 >= 900) {
          const bg = bgAt(x, y);
          const p0 = c[0] - bg[0];
          const p1 = c[1] - bg[1];
          const p2 = c[2] - bg[2];
          const t = (p0 * refDir0 + p1 * refDir1 + p2 * refDir2) / refDirL2;
          if (t >= 0.28 && t <= 1.3) {
            const perp = Math.hypot(p0 - t * refDir0, p1 - t * refDir1, p2 - t * refDir2);
            if (perp <= Math.max(36, refDirLen * 0.2)) keep = true;
          }
        }
        if (keep) {
          refined[idx] = 1;
          refinedCount++;
        }
      }
    }
    if (refinedCount > 0) {
      const b2 = boundsOf(refined);
      if (b2) {
        useMask = refined;
        b = b2;
      }
    }
    const inkWidth = b.right - b.left + 1;
    const inkHeight = b.bottom - b.top + 1;

    const colInk = new Uint16Array(width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (useMask[y * width + x]) colInk[x]++;
      }
    }

    // Half-contrast coverage, comparable to rendered alpha > 128.
    const strongT = Math.max(48, maxDist * 0.5);
    const strongMask = new Uint8Array(n);
    let strongCount = 0;
    for (let y = b.top; y <= b.bottom; y++) {
      for (let x = b.left; x <= b.right; x++) {
        const idx = y * width + x;
        if (!useMask[idx]) continue;
        const bg = bgAt(x, y);
        const c = px(x, y);
        const d =
          Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]);
        if (d >= strongT) {
          strongMask[idx] = 1;
          strongCount++;
        }
      }
    }

    // Erase mask: refined ink plus faint antialiasing just outside it (pixels
    // lying on the bg -> fg blend line but below the refine cutoff). The patch
    // builder repaints a small ring around this mask so no faint glyph fringe
    // survives after the text is replaced.
    const eraseMask = new Uint8Array(n);
    eraseMask.set(useMask);
    const pad = 4;
    const ex0 = Math.max(0, b.left - pad);
    const ex1 = Math.min(width - 1, b.right + pad);
    const ey0 = Math.max(0, b.top - pad);
    const ey1 = Math.min(height - 1, b.bottom + pad);
    const dir0 = fg[0] - bgGlobal[0];
    const dir1 = fg[1] - bgGlobal[1];
    const dir2 = fg[2] - bgGlobal[2];
    const dirL2 = dir0 * dir0 + dir1 * dir1 + dir2 * dir2;
    if (dirL2 >= 900) {
      for (let y = ey0; y <= ey1; y++) {
        for (let x = ex0; x <= ex1; x++) {
          const idx = y * width + x;
          if (eraseMask[idx] || foreign[idx]) continue;
          const c = px(x, y);
          const bg = bgAt(x, y);
          const p0 = c[0] - bg[0];
          const p1 = c[1] - bg[1];
          const p2 = c[2] - bg[2];
          const d = Math.abs(p0) + Math.abs(p1) + Math.abs(p2);
          if (d < 16) continue;
          const t = (p0 * dir0 + p1 * dir1 + p2 * dir2) / dirL2;
          if (t < 0.03 || t > 1.3) continue;
          const perp = Math.hypot(p0 - t * dir0, p1 - t * dir1, p2 - t * dir2);
          if (perp <= 36) eraseMask[idx] = 1;
        }
      }
    }
    const eb = boundsOf(eraseMask) || b;

    // Stroke thickness hint: median horizontal ink run inside the ink band.
    const runs = [];
    for (let y = b.top; y <= b.bottom; y++) {
      let run = 0;
      for (let x = b.left; x <= b.right; x++) {
        if (useMask[y * width + x]) {
          run++;
        } else if (run > 0) {
          runs.push(run);
          run = 0;
        }
      }
      if (run > 0) runs.push(run);
    }
    runs.sort((p, q) => p - q);
    const medianRun = runs.length ? runs[runs.length >> 1] : 1;

    const bgT0 = 0;
    const bgT1 = height - 1;
    const bgTopArr = new Array(width);
    const bgBotArr = new Array(width);
    for (let x = 0; x < width; x++) {
      bgTopArr[x] = bgAt(x, bgT0);
      bgBotArr[x] = bgAt(x, bgT1);
    }
    return {
      width,
      height,
      mask: useMask,
      strongMask,
      eraseMask,
      colInk,
      ink: { x: b.left, y: b.top, width: inkWidth, height: inkHeight },
      eraseInk: {
        x: eb.left,
        y: eb.top,
        width: eb.right - eb.left + 1,
        height: eb.bottom - eb.top + 1,
      },
      fg,
      bgGlobal,
      bgTop: bgTopArr,
      bgBottom: bgBotArr,
      bgT0,
      bgT1,
      bgCoef,
      bgYMean,
      bgYScale,
      bgDeg,
      bgRms,
      textured,
      bgRowMode: false,
      bgLeft: null,
      bgRight: null,
      bgRowWidth: width,
      bgRowOffset: 0,
      coverage: b.count / Math.max(1, inkWidth * inkHeight),
      coverageStrong: strongCount / Math.max(1, inkWidth * inkHeight),
      strokeRatio: medianRun / Math.max(1, inkHeight),
      inkCount: b.count,
    };
  }

  /** Restrict an analysis to the column range [x0, x1) (used for mixed segments). */
  function sliceAnalysis(a, x0, x1) {
    if (!a) return null;
    x0 = clamp(Math.floor(x0), 0, a.width - 1);
    x1 = clamp(Math.ceil(x1), x0 + 1, a.width);
    const w = x1 - x0;
    const h = a.height;
    const mask = new Uint8Array(w * h);
    const strongMask = new Uint8Array(w * h);
    const eraseMask = new Uint8Array(w * h);
    const colInk = new Uint16Array(w);
    let left = w;
    let right = -1;
    let top = h;
    let bottom = -1;
    let count = 0;
    let strongCount = 0;
    let el = w;
    let er = -1;
    let et = h;
    let eb = -1;
    const hasStrong = !!a.strongMask;
    const hasErase = !!a.eraseMask;
    for (let y = 0; y < h; y++) {
      for (let x = x0; x < x1; x++) {
        const mx = x - x0;
        const src = y * a.width + x;
        const dst = y * w + mx;
        if (a.mask[src]) {
          mask[dst] = 1;
          colInk[mx]++;
          count++;
          if (mx < left) left = mx;
          if (mx > right) right = mx;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
        if (hasStrong && a.strongMask[src]) {
          strongMask[dst] = 1;
          strongCount++;
        }
        if (hasErase ? a.eraseMask[src] : a.mask[src]) {
          eraseMask[dst] = 1;
          if (mx < el) el = mx;
          if (mx > er) er = mx;
          if (y < et) et = y;
          if (y > eb) eb = y;
        }
      }
    }
    if (right < 0) return null;
    const inkW = right - left + 1;
    const inkH = bottom - top + 1;
    const eraseInk =
      er >= 0
        ? { x: el, y: et, width: er - el + 1, height: eb - et + 1 }
        : { x: left, y: top, width: inkW, height: inkH };
    return {
      width: w,
      height: h,
      mask,
      strongMask,
      eraseMask,
      colInk,
      ink: { x: left, y: top, width: inkW, height: inkH },
      eraseInk,
      fg: a.fg,
      bgGlobal: a.bgGlobal,
      bgTop: a.bgTop.slice(x0, x1),
      bgBottom: a.bgBottom.slice(x0, x1),
      bgT0: a.bgT0,
      bgT1: a.bgT1,
      bgCoef: a.bgCoef ? a.bgCoef.slice(x0, x1) : null,
      bgYMean: a.bgYMean,
      bgYScale: a.bgYScale,
      bgDeg: a.bgDeg,
      bgRms: a.bgRms,
      textured: a.textured,
      bgRowMode: false,
      bgLeft: null,
      bgRight: null,
      bgRowWidth: a.bgRowWidth,
      bgRowOffset: a.bgRowOffset + x0,
      coverage: count / Math.max(1, inkW * inkH),
      coverageStrong: strongCount / Math.max(1, inkW * inkH),
      strokeRatio: a.strokeRatio,
      inkCount: count,
    };
  }

  /** Interpolated background colour at (x, y) relative to the analysis region. */
  function bgAtOf(a, x, y) {
    if (a.bgRowMode) {
      const L = a.bgLeft[y];
      const R = a.bgRight[y];
      const ox = a.bgRowOffset + x;
      const t = a.bgRowWidth > 1 ? ox / (a.bgRowWidth - 1) : 0;
      return [L[0] + (R[0] - L[0]) * t, L[1] + (R[1] - L[1]) * t, L[2] + (R[2] - L[2]) * t];
    }
    if (a.bgCoef) {
      const xi = clamp(Math.floor(x), 0, a.bgCoef.length - 1);
      const cf = a.bgCoef[xi];
      // Clamp to the fitted range: evaluating the quadratic far outside the
      // sampled rows (e.g. copy-patch source offsets) would explode.
      const t = clamp((y - a.bgYMean) / (a.bgYScale || 1), -1, 1);
      return [
        cf[0] + cf[1] * t + cf[2] * t * t,
        cf[3] + cf[4] * t + cf[5] * t * t,
        cf[6] + cf[7] * t + cf[8] * t * t,
      ];
    }
    const T = a.bgTop && a.bgTop[x];
    const B = a.bgBottom && a.bgBottom[x];
    if (!T && !B) return a.bgGlobal || [255, 255, 255];
    const top = T || B;
    const bot = B || T;
    const t = clamp((y - a.bgT0) / (a.bgT1 - a.bgT0 || 1), 0, 1);
    return [
      top[0] + (bot[0] - top[0]) * t,
      top[1] + (bot[1] - top[1]) * t,
      top[2] + (bot[2] - top[2]) * t,
    ];
  }

  /**
   * Build an opaque background patch that erases the ink (including faint
   * antialiasing captured by the erase mask, plus a 1px border) using the
   * interpolated background. Coordinates are relative to the analysis region.
   */
  function buildPatch(a, opts) {
    if (!a || !a.ink) return null;
    const o = opts || {};
    const ex = o.expandX == null ? 1 : o.expandX;
    const ey = o.expandY == null ? 1 : o.expandY;
    const eb = a.eraseInk || a.ink;
    const em = a.eraseMask || a.mask;
    let x0 = Math.max(0, eb.x - ex);
    let x1 = Math.min(a.width, eb.x + eb.width + ex);
    if (o.clipX0 != null) x0 = Math.max(x0, Math.floor(o.clipX0));
    if (o.clipX1 != null) x1 = Math.min(x1, Math.ceil(o.clipX1));
    let y0 = Math.max(0, eb.y - ey);
    let y1 = Math.min(a.height, eb.y + eb.height + ey);
    if (o.clipY0 != null) y0 = Math.max(y0, Math.ceil(o.clipY0));
    if (o.clipY1 != null) y1 = Math.min(y1, Math.floor(o.clipY1));
    if (x1 <= x0 || y1 <= y0) return null;
    const w = x1 - x0;
    const h = y1 - y0;
    const out = new Uint8ClampedArray(w * h * 4);
    let covered = 0;
    const rad = 2;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        // Only ink pixels (plus a 2px ring to swallow antialiasing) need
        // repainting; everything else stays transparent so the original
        // background (gradients, photos, patterns) shows through untouched.
        let hit = false;
        for (let dy = -rad; dy <= rad && !hit; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= a.height) continue;
          for (let dx = -rad; dx <= rad; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= a.width) continue;
            if (em[yy * a.width + xx]) {
              hit = true;
              break;
            }
          }
        }
        if (o.protect && o.protect[y * a.width + x]) continue;
        if (!hit) continue;
        const bg = bgAtOf(a, x, y);
        const idx = ((y - y0) * w + (x - x0)) * 4;
        out[idx] = bg[0];
        out[idx + 1] = bg[1];
        out[idx + 2] = bg[2];
        out[idx + 3] = 255;
        covered++;
      }
    }
    if (covered === 0) return null;
    return { x: x0, y: y0, width: w, height: h, data: out };
  }

  /**
   * Estimate the original font size (px) from the measured ink height and the
   * font's own ink-height ratio for the recognized text. Falls back to a
   * calibrated OCR-box ratio when no usable ink exists.
   */
  function solveFontSize(inkHeight, inkRatio, boxHeight, minPx, maxPx) {
    const lo = Math.max(minPx == null ? 6 : minPx, 1);
    const hi = Math.max(lo, maxPx == null ? 400 : maxPx);
    if (inkHeight >= 3 && inkRatio > 0.2) {
      const est = inkHeight / inkRatio;
      const boxLo = Math.max(lo, (boxHeight || 0) * 0.5);
      const boxHi = Math.max(boxLo, (boxHeight || 0) * 1.6);
      return clamp(est, boxLo, boxHi);
    }
    const fallback = (boxHeight || inkHeight * 1.2 || 14) * 0.86;
    return clamp(fallback, lo, hi);
  }

  function tokenize(line) {
    const tokens = [];
    let buf = "";
    for (const ch of line) {
      if (CJK_RE.test(ch)) {
        if (buf) {
          tokens.push(buf);
          buf = "";
        }
        tokens.push(ch);
      } else if (ch === " ") {
        buf += ch;
        tokens.push(buf);
        buf = "";
      } else {
        buf += ch;
      }
    }
    if (buf) tokens.push(buf);
    return tokens;
  }

  /** Wrap text to maxW at fontPx; measure(str, fontPx) returns px width. */
  function wrapText(text, maxW, fontPx, measure) {
    const lines = [];
    for (const rawLine of String(text).split("\n")) {
      const tokens = tokenize(rawLine);
      let cur = "";
      for (const tk of tokens) {
        const trimmed = tk.trim();
        // A single token wider than maxW: hard-break it by character.
        if (trimmed !== "" && measure(trimmed, fontPx) > maxW && Array.from(trimmed).length > 1) {
          if (cur !== "") {
            lines.push(cur.replace(/\s+$/, ""));
            cur = "";
          }
          let chunk = "";
          for (const ch of trimmed) {
            if (chunk !== "" && measure(chunk + ch, fontPx) > maxW) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          cur = chunk;
          continue;
        }
        const trial = cur + tk;
        if (cur !== "" && measure(trial, fontPx) > maxW) {
          // Hanging punctuation: never push a closing mark to the next line.
          if (/^[\u3000-\u303f\uff00-\uffef.,;:!?)\]]+$/.test(tk)) {
            cur = trial;
          } else {
            lines.push(cur.replace(/\s+$/, ""));
            cur = tk.replace(/^\s+/, "");
          }
        } else {
          cur = trial;
        }
      }
      lines.push(cur.replace(/\s+$/, ""));
    }
    // Never leave a lone closing punctuation mark on its own line.
    for (let i = lines.length - 1; i > 0; i--) {
      const last = lines[i];
      if (/^[\u3000-\u303f\uff00-\uffef.,;:!?)\]]+$/.test(last.trim()) && lines[i - 1].trim() !== "") {
        lines[i - 1] += last;
        lines.splice(i, 1);
      }
    }
    return lines.length ? lines : [""];
  }

  /**
   * Largest font size in [minFontPx, fontPx] whose wrapped text fits maxLines
   * at maxW. Never enlarges past the source font size. `overflow` is true when
   * even minFontPx cannot fit the text in maxLines, so callers can expand the
   * line or keep the source text instead of spilling over neighbours.
   */
  function fitText(text, maxW, maxLines, fontPx, minFontPx, measure) {
    const limit = Math.max(1, maxLines);
    let lines = wrapText(text, maxW, fontPx, measure);
    if (lines.length <= limit) return { fontPx, lines, overflow: false };
    for (let f = fontPx - 0.5; f >= minFontPx; f -= 0.5) {
      const tryLines = wrapText(text, maxW, f, measure);
      if (tryLines.length <= limit) return { fontPx: f, lines: tryLines, overflow: false };
    }
    return {
      fontPx: minFontPx,
      lines: wrapText(text, maxW, minFontPx, measure),
      overflow: true,
    };
  }

  /**
   * Largest font size that keeps the text on one line within maxW. Used for
   * inline pieces of a mixed line so they never wrap over neighbouring lines.
   * `overflow` is true when even minFontPx is wider than maxW.
   */
  function fitSingleLine(text, maxW, fontPx, minFontPx, measure) {
    if (measure(text, fontPx) <= maxW) return { fontPx, lines: [text], overflow: false };
    for (let f = fontPx - 0.5; f >= minFontPx; f -= 0.5) {
      if (measure(text, f) <= maxW) return { fontPx: f, lines: [text], overflow: false };
    }
    return { fontPx: minFontPx, lines: [text], overflow: true };
  }

  /**
   * Pick the alignment whose edges vary least across the paragraph's lines.
   * lines: [{ x, w }]; tolerance in px.
   */
  function alignmentOf(lines, tolerance) {
    if (!lines || lines.length < 2) return "left";
    const left = lines.map((l) => l.x);
    const right = lines.map((l) => l.x + l.w);
    const center = lines.map((l) => l.x + l.w / 2);
    const spread = (arr) => Math.max.apply(null, arr) - Math.min.apply(null, arr);
    const ls = spread(left);
    const rs = spread(right);
    const cs = spread(center);
    const tol = tolerance == null ? 8 : tolerance;
    let best = "left";
    let bestSpread = ls;
    if (cs < bestSpread) {
      best = "center";
      bestSpread = cs;
    }
    if (rs < bestSpread) {
      best = "right";
      bestSpread = rs;
    }
    return bestSpread <= tol ? best : "left";
  }

  /**
   * Match per-item texts back to character offsets in the normalized line
   * text, ignoring whitespace differences. Returns null when the items do not
   * line up with the line text.
   */
  function locateItemSpans(lineText, items) {
    if (!Array.isArray(items) || items.length === 0) return null;
    const text = String(lineText || "");
    const spans = [];
    let pos = 0;
    for (const item of items) {
      const target = String((item && item.text) || "").replace(/\s+/g, "");
      if (!target) continue;
      let q = pos;
      let matched = 0;
      let start = -1;
      let end = -1;
      while (q < text.length && matched < target.length) {
        const ch = text[q];
        if (/\s/.test(ch)) {
          q++;
          continue;
        }
        if (ch !== target[matched]) return null;
        if (matched === 0) start = q;
        matched++;
        end = q + 1;
        q++;
      }
      if (matched !== target.length) return null;
      spans.push({ start, end, box: item.box });
      pos = end;
    }
    return spans.length ? spans : null;
  }

  /** Blank column runs inside [x0, x1] of a column-ink profile. */
  function blankRuns(colInk, x0, x1) {
    const gaps = [];
    const from = Math.max(0, Math.floor(x0));
    const to = Math.min(colInk.length, Math.ceil(x1));
    let start = -1;
    for (let x = from; x < to; x++) {
      if (colInk[x] === 0) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        gaps.push({ start, end: x });
        start = -1;
      }
    }
    if (start >= 0) gaps.push({ start, end: to });
    return gaps;
  }

  /** Snap an estimated x to the nearest candidate within range, else keep it. */
  function snapBoundary(est, candidates, range) {
    let best = est;
    let bestD = Infinity;
    if (candidates) {
      for (const c of candidates) {
        const d = Math.abs(c - est);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
    }
    return bestD <= range ? best : est;
  }

  /** Ink coverage of a rendered text alpha mask (half-contrast pixels). */
  function coverageOfAlpha(data, w, h) {
    let left = w;
    let right = -1;
    let top = h;
    let bottom = -1;
    let count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] <= 128) continue;
        count++;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (right < 0) return 0;
    return count / Math.max(1, (right - left + 1) * (bottom - top + 1));
  }

  const api = {
    CJK_RE,
    clamp,
    colorDist,
    rgbString,
    medianColor,
    bgAtOf,
    analyzeRegion,
    sliceAnalysis,
    buildPatch,
    solveFontSize,
    tokenize,
    wrapText,
    fitText,
    fitSingleLine,
    alignmentOf,
    locateItemSpans,
    blankRuns,
    snapBoundary,
    coverageOfAlpha,
  };

  if (root) root.DockwispTransLayout = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
