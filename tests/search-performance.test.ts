import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  rendererSearchDiagnostic,
  sampleRendererProbe,
  SEARCH_VISIBLE_ROWS,
  shouldReportSearchTiming,
} from "../src/core/search-performance";

test("search serialisation limits icon work to the visible rows", () => {
  assert.equal(SEARCH_VISIBLE_ROWS, 8);
  const source = readFileSync(path.join(process.cwd(), "src/main/index.ts"), "utf8");
  assert.match(source, /matches\.map\(\(match, index\) =>/);
  assert.match(source, /match\.kind === "app" && index < SEARCH_VISIBLE_ROWS/);
  assert.doesNotMatch(source, /iconBudget/);
  assert.doesNotMatch(source, /await systemIconsReady/);
  assert.match(source, /void warmSystemIcons\(\)/);
});

test("renderer search diagnostics omit query and clipboard content", () => {
  const line = rendererSearchDiagnostic({
    stage: "search",
    inputToPaintMs: 83.7,
    ipcMs: 55.2,
    renderMs: 4.1,
    results: 36,
    query: "private search text",
    clipboard: "private clipboard text",
  });
  assert.equal(
    line,
    "renderer search inputToPaintMs=84 ipcMs=55 renderMs=4 results=36",
  );
  assert.equal(line?.includes("private"), false);
  assert.equal(rendererSearchDiagnostic({ stage: "unknown", ipcMs: 100 }), null);
});

test("launcher renders one visible chunk before deferring off-screen rows", () => {
  const source = readFileSync(
    path.join(process.cwd(), "src/renderer/launcher/app.js"),
    "utf8",
  );
  assert.match(source, /appendRenderedResults\(0, MAX_VISIBLE_ROWS\)/);
  assert.match(source, /requestAnimationFrame\(appendChunk\)/);
  assert.match(source, /token !== resultRenderToken/);
  assert.match(
    source,
    /if \(results\.children\.length >= startIndex\) appendRenderedResults\(startIndex\)/,
  );
  assert.match(source, /api\.onIndexUpdated\(\(\) => \{[\s\S]*?void runTypedSearch\(\)/);
});

test("renderer diagnostics are accepted only from the launcher", () => {
  const source = readFileSync(path.join(process.cwd(), "src/main/index.ts"), "utf8");
  assert.match(
    source,
    /ipcMain\.on\("launcher:search-diagnostic", \(event, raw: unknown\) => \{[\s\S]*?event\.sender !== launcher\.webContents/,
  );
});

test("a real stall while the launcher is visible is still reported", () => {
  const visible = sampleRendererProbe({ at: 1_000, visibility: 0, hidden: false }, 1_250, 0, false);
  assert.equal(visible.stallMs, null);
  const stalled = sampleRendererProbe(visible.probe, 1_250 + 250 + 420, 0, false);
  assert.equal(stalled.stallMs, 420);
  assert.deepEqual(stalled.probe, { at: 1_920, visibility: 0, hidden: false });
});

test("a throttled tick that runs after showing but before visibilitychange is skipped", () => {
  // Baseline taken while hidden; the window is shown and the timer fires
  // before the visibilitychange event bumps the counter.
  const sample = sampleRendererProbe({ at: 0, visibility: 1, hidden: true }, 5_826, 1, false);
  assert.equal(sample.stallMs, null);
  assert.deepEqual(sample.probe, { at: 5_826, visibility: 1, hidden: false });
  const next = sampleRendererProbe(sample.probe, 5_826 + 250 + 300, 1, false);
  assert.equal(next.stallMs, 300);
});

test("throttled timers while the launcher is hidden are not reported as stalls", () => {
  let probe = { at: 0, visibility: 0, hidden: false };
  // Hidden: about one tick per second, then one per minute (search.log pattern).
  for (const now of [1_000, 2_000, 2_793, 62_543, 122_293]) {
    const sample = sampleRendererProbe(probe, now, 1, true);
    assert.equal(sample.stallMs, null);
    probe = sample.probe;
  }
  // First tick after showing again spans the hidden period: the baseline was
  // reset by the visibility change, so it is skipped too.
  const reshown = sampleRendererProbe(probe, 122_400, 2, false);
  assert.equal(reshown.stallMs, null);
  const next = sampleRendererProbe(reshown.probe, 122_650, 2, false);
  assert.equal(next.stallMs, null);
});

test("a search painted across a hidden period is not reported", () => {
  const slowPaint = { inputToPaintMs: 0, ipcMs: 1, renderMs: 0, paintMs: 5_826 };
  assert.equal(shouldReportSearchTiming(slowPaint, 3, 4, false), false);
  assert.equal(shouldReportSearchTiming(slowPaint, 3, 3, true), false);
  assert.equal(shouldReportSearchTiming(slowPaint, 3, 3, false), true);
  const fast = { inputToPaintMs: 20, ipcMs: 10, renderMs: 4, paintMs: 12 };
  assert.equal(shouldReportSearchTiming(fast, 0, 0, false), false);
});

test("launcher renderer keeps its probe helpers in sync with core", () => {
  const source = readFileSync(path.join(process.cwd(), "src/renderer/launcher/app.js"), "utf8");
  assert.match(source, /document\.addEventListener\("visibilitychange", \(\) => \{\s*launcherVisibility \+= 1;/);
  assert.match(source, /document\.visibilityState === "hidden"/);
  assert.match(source, /if \(hidden \|\| probe\.hidden \|\| probe\.visibility !== visibility\) return \{ probe: next, stallMs: null \};/);
  const core = readFileSync(path.join(process.cwd(), "src/core/search-performance.ts"), "utf8");
  assert.match(core, /if \(hidden \|\| probe\.hidden \|\| probe\.visibility !== visibility\) return \{ probe: next, stallMs: null \};/);
  assert.match(source, /if \(hidden \|\| startVisibility !== endVisibility\) return false;/);
  assert.doesNotMatch(source, /rendererProbeTick/);
  const windows = readFileSync(path.join(process.cwd(), "src/main/windows.ts"), "utf8");
  assert.doesNotMatch(windows, /backgroundThrottling/);
});
