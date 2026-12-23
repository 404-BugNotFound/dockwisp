import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  defaultLauncherPoint,
  initialLauncherGeometry,
  launcherAnimationFrame,
  launcherGeometryAfterRebuild,
  normalizeResizeRequest,
  planLauncherMove,
  planLauncherReset,
  planLauncherResize,
  planLauncherShow,
  type LauncherGeometry,
  type LauncherPoint,
  type LauncherRect,
} from "../src/core/launcher-geometry";

const COMPACT = 720;
const SETTINGS = { width: 1000, height: 660 };
// The user's Remote Desktop session: 1920x1080 at 125% = 1536x864 DIP.
const AREA: LauncherRect = { x: 0, y: 0, width: 1536, height: 864 };
const AREAS = [AREA];
// Heights the renderer sends while typing: bar, home grid, result counts.
const TYPING_HEIGHTS = [64, 578, 596, 532, 340, 148, 596, 212, 64, 596, 404, 596, 148, 596, 596];

function show(
  state: LauncherGeometry,
  saved: LauncherPoint | null,
  openSettings = false,
  areas: LauncherRect[] = AREAS,
  cursorArea: LauncherRect = AREA,
): LauncherGeometry {
  return planLauncherShow({
    state,
    saved,
    openSettings,
    settingsSize: SETTINGS,
    compactWidth: COMPACT,
    workAreas: areas,
    cursorArea,
  });
}

function resize(state: LauncherGeometry, height: number, width?: number) {
  return planLauncherResize(
    state,
    normalizeResizeRequest(height, width, COMPACT),
    COMPACT,
    AREAS,
    AREA,
  );
}

/**
 * Stand-in for a frameless window on a 125% display: every setBounds reads
 * back 1-3 DIP larger, as measured on the opaque Remote Desktop launcher.
 */
class ScaledWindow {
  private bounds: LauncherRect = { x: 0, y: 0, width: COMPACT, height: 64 };
  private reads = 0;
  setBounds(bounds: LauncherRect): void {
    this.bounds = { ...bounds };
  }
  getBounds(): LauncherRect {
    const grow = 1 + (this.reads++ % 3);
    return { ...this.bounds, width: this.bounds.width + grow, height: this.bounds.height + 1 };
  }
}

test("15 result-height changes keep x and y even when the window reads back 721-723 wide", () => {
  const window = new ScaledWindow();
  let state = show(initialLauncherGeometry(COMPACT), { x: 494, y: 176 });
  window.setBounds(state.layout);
  const positions: string[] = [];
  for (const height of TYPING_HEIGHTS) {
    const readBack = window.getBounds();
    assert.ok(readBack.width >= 721 && readBack.width <= 723);
    const plan = resize(state, height);
    assert.equal(plan.animate, false);
    state = plan;
    window.setBounds(plan.layout);
    positions.push(`${plan.layout.x},${plan.layout.y}`);
    assert.equal(plan.layout.width, COMPACT);
  }
  assert.deepEqual(new Set(positions), new Set(["494,176"]));
});

test("the old read-back algorithm drifts on the same window, so the stand-in is meaningful", () => {
  const window = new ScaledWindow();
  window.setBounds({ x: 494, y: 176, width: COMPACT, height: 64 });
  for (const height of TYPING_HEIGHTS) {
    const bounds = window.getBounds();
    const centerX = bounds.x + bounds.width / 2;
    const x = COMPACT === bounds.width ? bounds.x : Math.round(centerX - COMPACT / 2);
    const y = Math.max(0, Math.min(bounds.y, AREA.height - height));
    window.setBounds({ x, y, width: COMPACT, height });
  }
  assert.ok(window.getBounds().x > 494 + 10);
});

test("opening and closing the hub returns to the exact compact position", () => {
  let state = show(initialLauncherGeometry(COMPACT), { x: 494, y: 176 });
  state = resize(state, 596);
  const opened = resize(state, 660, 1000);
  assert.equal(opened.animate, true);
  assert.deepEqual(opened.compactOrigin, { x: 494, y: 176 });
  // Grows from the bar's center and is kept inside the work area.
  assert.deepEqual(opened.layout, { x: 354, y: 176, width: 1000, height: 660 });
  const stillOpen = resize(opened, 660, 1000);
  assert.equal(stillOpen.animate, false);
  assert.deepEqual(stillOpen.layout, opened.layout);
  const closed = resize(stillOpen, 64);
  assert.equal(closed.animate, true);
  assert.deepEqual(closed.layout, { x: 494, y: 176, width: COMPACT, height: 64 });
  assert.equal(closed.compactOrigin, null);
  // closeSettings re-runs the search, which resizes again mid-animation.
  const rerun = resize(closed, 596);
  assert.deepEqual(rerun.layout, { x: 494, y: 176, width: COMPACT, height: 596 });
});

test("a hub pushed up by the screen edge still closes to the pre-open position", () => {
  let state = show(initialLauncherGeometry(COMPACT), { x: 1200, y: 600 });
  const opened = resize(state, 660, 1000);
  assert.deepEqual(opened.layout, { x: 536, y: 204, width: 1000, height: 660 });
  // The user drags the hub by its title bar before closing it.
  state = planLauncherMove(opened, { x: 300, y: 100 }, COMPACT, AREAS, AREA);
  assert.deepEqual(state.compactOrigin, { x: 1200, y: 600 });
  const closed = resize(state, 64);
  assert.deepEqual(closed.layout, { x: 1200, y: 600, width: COMPACT, height: 64 });
});

test("opening settings from the tray clamps the hub and closing returns to the saved bar", () => {
  const opened = show(initialLauncherGeometry(COMPACT), { x: 1000, y: 500 }, true);
  assert.deepEqual(opened.layout, { x: 536, y: 204, width: 1000, height: 660 });
  assert.deepEqual(opened.compactOrigin, { x: 1000, y: 500 });
  // The renderer confirms the hub size, then closes it.
  const confirmed = resize(opened, 660, 1000);
  assert.deepEqual(confirmed.layout, opened.layout);
  const closed = resize(confirmed, 64);
  assert.deepEqual(closed.layout, { x: 1000, y: 500, width: COMPACT, height: 64 });
});

test("near the bottom edge y stays put and the height is cut to the room left", () => {
  let state = show(initialLauncherGeometry(COMPACT), { x: 301, y: 457 });
  state = resize(state, 596);
  assert.deepEqual(state.layout, { x: 301, y: 457, width: COMPACT, height: 864 - 457 });
  assert.equal(state.requestedHeight, 596);
  state = resize(state, 148);
  assert.deepEqual(state.layout, { x: 301, y: 457, width: COMPACT, height: 148 });
  state = resize(state, 596);
  assert.equal(state.layout.y, 457);
  assert.equal(state.layout.height, 407);
});

test("at the very bottom the search bar keeps 64px and never moves", () => {
  let state = show(initialLauncherGeometry(COMPACT), { x: 300, y: 830 });
  state = resize(state, 596);
  assert.deepEqual(state.layout, { x: 300, y: 830, width: COMPACT, height: 64 });
  const dragged = planLauncherMove(state, { x: 300, y: 600 }, COMPACT, AREAS, AREA);
  assert.deepEqual(dragged.layout, { x: 300, y: 600, width: COMPACT, height: 264 });
  const back = planLauncherMove(dragged, { x: 300, y: 820 }, COMPACT, AREAS, AREA);
  assert.deepEqual(back.layout, { x: 300, y: 820, width: COMPACT, height: 64 });
});

test("showing again keeps the last result height but re-fits it to the saved position", () => {
  let state = show(initialLauncherGeometry(COMPACT), { x: 494, y: 176 });
  state = resize(state, 596);
  const reshown = show(state, { x: 494, y: 700 });
  assert.deepEqual(reshown.layout, { x: 494, y: 700, width: COMPACT, height: 164 });
  assert.equal(reshown.requestedHeight, 596);
});

test("a saved position that is no longer visible falls back to the default", () => {
  const state = show(initialLauncherGeometry(COMPACT), { x: 3000, y: 200 });
  assert.deepEqual(defaultLauncherPoint(COMPACT, AREA), { x: 408, y: 156 });
  assert.deepEqual(state.layout, { x: 408, y: 156, width: COMPACT, height: 64 });
  const unset = show(initialLauncherGeometry(COMPACT), null);
  assert.deepEqual(unset.layout, state.layout);
});

test("with two displays the saved absolute position is kept; the default follows the cursor", () => {
  const right: LauncherRect = { x: 1536, y: 0, width: 1920, height: 1040 };
  const areas = [AREA, right];
  const kept = show(initialLauncherGeometry(COMPACT), { x: 2000, y: 300 }, false, areas, AREA);
  assert.deepEqual(kept.layout, { x: 2000, y: 300, width: COMPACT, height: 64 });
  const fallback = show(initialLauncherGeometry(COMPACT), { x: 5000, y: 300 }, false, areas, right);
  assert.deepEqual(fallback.layout, { x: 2136, y: 187, width: COMPACT, height: 64 });
});

test("a Remote Desktop rebuild starts a 64px compact window at the bar's position", () => {
  let state = show(initialLauncherGeometry(COMPACT), { x: 494, y: 176 });
  state = resize(state, 596);
  const rebuilt = launcherGeometryAfterRebuild(state, COMPACT);
  assert.deepEqual(rebuilt, {
    layout: { x: 494, y: 176, width: COMPACT, height: 64 },
    requestedHeight: 64,
    compactOrigin: null,
  });
  const hubOpen = resize(state, 660, 1000);
  const rebuiltFromHub = launcherGeometryAfterRebuild(hubOpen, COMPACT);
  assert.deepEqual(rebuiltFromHub.layout, { x: 494, y: 176, width: COMPACT, height: 64 });
  // The rebuilt page resizes again; nothing from the old window leaks in.
  const after = resize(show(rebuiltFromHub, { x: 494, y: 176 }), 212);
  assert.deepEqual(after.layout, { x: 494, y: 176, width: COMPACT, height: 212 });
});

test("reset moves the bar to the default, or sets the hub's return point", () => {
  let state = show(initialLauncherGeometry(COMPACT), { x: 100, y: 600 });
  state = resize(state, 404);
  const reset = planLauncherReset(state, COMPACT, AREAS, AREA);
  assert.deepEqual(reset.layout, { x: 408, y: 156, width: COMPACT, height: 404 });
  const hub = resize(state, 660, 1000);
  const hubReset = planLauncherReset(hub, COMPACT, AREAS, AREA);
  assert.deepEqual(hubReset.compactOrigin, { x: 408, y: 156 });
  assert.deepEqual(resize(hubReset, 64).layout, { x: 408, y: 156, width: COMPACT, height: 64 });
});

test("untrusted resize requests are clamped and the animation lands on the target", () => {
  assert.deepEqual(normalizeResizeRequest("x", null, COMPACT), { width: COMPACT, height: 64 });
  assert.deepEqual(normalizeResizeRequest(5000, 9000, COMPACT), { width: 1200, height: 700 });
  assert.deepEqual(normalizeResizeRequest(Number.NaN, 300, COMPACT), { width: COMPACT, height: 64 });
  const from = { x: 494, y: 176, width: 720, height: 596 };
  const to = { x: 354, y: 176, width: 1000, height: 660 };
  assert.deepEqual(launcherAnimationFrame(from, to, 0), from);
  assert.deepEqual(launcherAnimationFrame(from, to, 1), to);
  assert.deepEqual(launcherAnimationFrame(from, to, 7), to);
});

test("main process derives launcher bounds from the logical geometry only", () => {
  const source = readFileSync(path.join(process.cwd(), "src/main/index.ts"), "utf8");
  const resizeHandler = /ipcMain\.on\("launcher:resize"[\s\S]*?\n {2}\}\);/.exec(source)?.[0] ?? "";
  assert.ok(resizeHandler.length > 0);
  assert.doesNotMatch(resizeHandler, /getBounds|getSize/);
  assert.match(resizeHandler, /planLauncherResize\(/);
  // Position is saved only by drag-end and reset, never by moves or quitting.
  assert.doesNotMatch(source, /suppressLauncherPositionSaveUntil/);
  assert.doesNotMatch(source, /on\("move", /);
  const beforeQuit = /app\.on\("before-quit"[\s\S]*?\n {2}\}\);/.exec(source)?.[0] ?? "";
  assert.doesNotMatch(beforeQuit, /persistLauncherPosition/);
  assert.match(source, /ipcMain\.on\("launcher:drag-end"[\s\S]*?persistLauncherPosition\(\)/);
  assert.match(source, /launcherGeometryAfterRebuild\(launcherGeometry, LAUNCHER_WIDTH\)/);
});
