import { BrowserWindow, screen } from "electron";
import path from "node:path";

export const LAUNCHER_WIDTH = 720;
export const LAUNCHER_HEIGHT = 64;
export const SETTINGS_WIDTH = 1000;
export const SETTINGS_HEIGHT = 660;

export interface LauncherPosition {
  x: number;
  y: number;
}

/**
 * True when this process was started inside a Remote Desktop session. Windows
 * sets SESSIONNAME to "RDP-Tcp#N" for RDP sessions and "Console" locally. The
 * value is inherited when the process starts and never updates, so it is only
 * the initial guess; the native helper reports the live state afterwards.
 */
export function isRemoteSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^rdp-/i.test(env.SESSIONNAME ?? "");
}

/** Launcher windows created opaque because a remote session cannot show them transparent. */
const opaqueLaunchers = new WeakSet<BrowserWindow>();

export interface LauncherWindowOptions {
  /** Opaque window for Remote Desktop sessions; defaults to isRemoteSession(). */
  opaque?: boolean;
  /** Background of the opaque window, matching the current theme. */
  opaqueBackground?: string;
}

export function createLauncherWindow(
  keepOpenOnBlur: () => boolean = () => false,
  options: LauncherWindowOptions = {},
): BrowserWindow {
  const opaque = options.opaque ?? isRemoteSession();
  const window = new BrowserWindow({
    width: LAUNCHER_WIDTH,
    height: LAUNCHER_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    // A transparent (layered) window may never appear in an RDP session, so
    // fall back to an opaque window there.
    transparent: !opaque,
    hasShadow: false,
    backgroundColor: opaque ? (options.opaqueBackground ?? "#1b1c23") : "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "launcher.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (opaque) opaqueLaunchers.add(window);
  void window.loadFile(
    path.join(__dirname, "..", "renderer", "launcher", "index.html"),
    opaque ? { query: { opaque: "1" } } : undefined,
  );
  let blurTimer: NodeJS.Timeout | null = null;
  window.on("blur", () => {
    if (blurTimer) clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (
        !window.isDestroyed() &&
        !window.isFocused() &&
        !window.webContents.isDevToolsOpened() &&
        !keepOpenOnBlur()
      ) {
        window.hide();
      }
    }, 140);
  });
  window.on("focus", () => {
    if (blurTimer) clearTimeout(blurTimer);
    blurTimer = null;
  });
  return window;
}

/** Whether the launcher window was created opaque for a Remote Desktop session. */
export function isOpaqueLauncher(window: BrowserWindow): boolean {
  return opaqueLaunchers.has(window);
}

/** Default placement: centered on the cursor's display, near 18% from the top. */
export function defaultLauncherPosition(width: number, height: number): LauncherPosition {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
  const y = Math.round(display.workArea.y + display.workArea.height * 0.18);
  return { x, y };
}

/**
 * Decide whether a saved position is usable: either the window's top-left lands
 * inside some display's work area, or at least 80px of the window stays visible
 * on one of them. Guards against positions left over from an unplugged monitor.
 */
function isPositionVisible(position: LauncherPosition, width: number, height: number): boolean {
  const MIN_VISIBLE = 80;
  for (const display of screen.getAllDisplays()) {
    const area = display.workArea;
    const inside =
      position.x >= area.x &&
      position.y >= area.y &&
      position.x < area.x + area.width &&
      position.y < area.y + area.height;
    if (inside) return true;
    const overlapX = Math.min(position.x + width, area.x + area.width) - Math.max(position.x, area.x);
    const overlapY = Math.min(position.y + height, area.y + area.height) - Math.max(position.y, area.y);
    if (overlapX >= MIN_VISIBLE && overlapY >= MIN_VISIBLE) return true;
  }
  return false;
}

/** Clamp a position so a window of the given size stays within its display's work area. */
function clampToWorkArea(
  position: LauncherPosition,
  width: number,
  height: number,
): LauncherPosition {
  const display = screen.getDisplayNearestPoint(position);
  const area = display.workArea;
  const x = Math.round(Math.max(area.x, Math.min(position.x, area.x + area.width - width)));
  const y = Math.round(Math.max(area.y, Math.min(position.y, area.y + area.height - height)));
  return { x, y };
}

export function showLauncher(
  window: BrowserWindow,
  openSettings = false,
  position?: LauncherPosition | null,
  activate?: () => void | Promise<unknown>,
): void {
  if (openSettings) {
    window.setSize(SETTINGS_WIDTH, SETTINGS_HEIGHT, false);
  }
  const [width, height] = window.getSize();
  // Prefer a persisted position when it is still visible on the current
  // monitor layout; otherwise fall back to the cursor-centered default.
  let target: LauncherPosition;
  if (position && isPositionVisible(position, width, height)) {
    // When opening settings the taller window may spill past the work area, so
    // clamp it back in. The compact launcher is left exactly where saved.
    target = openSettings ? clampToWorkArea(position, width, height) : position;
  } else {
    target = defaultLauncherPosition(width, height);
    if (openSettings) target = clampToWorkArea(target, width, height);
  }
  const { x, y } = target;
  // Each call supersedes any reveal still waiting on an earlier one.
  const generation = (showGenerations.get(window) ?? 0) + 1;
  showGenerations.set(window, generation);
  const current = (): boolean =>
    !window.isDestroyed() && showGenerations.get(window) === generation;
  // Runs once the window is in the foreground: give the page keyboard focus
  // and tell the renderer, which focuses the search box. Doing this before the
  // foreground switch leaves the input without focus when another app (e.g.
  // Windows Settings) was active.
  const afterForeground = (): void => {
    if (!current()) return;
    window.webContents.focus();
    window.webContents.send(
      openSettings ? "launcher:open-settings" : "launcher:focus",
      openSettings ? undefined : screen.getCursorScreenPoint(),
    );
  };
  // Electron's focus() alone often fails for a background process, which
  // leaves the launcher behind the foreground window and never blurred. Raise
  // it, then let the caller force the foreground through the input helper.
  const bringToFront = (): void => {
    window.setAlwaysOnTop(true);
    window.moveTop();
    window.focus();
    let pending: void | Promise<unknown> = undefined;
    try {
      pending = activate?.();
    } catch {
      pending = undefined;
    }
    // The helper activates the window asynchronously; wait for its answer so
    // the page focus lands after the final foreground switch.
    void Promise.resolve(pending)
      .catch(() => undefined)
      .then(afterForeground);
  };
  const showAtTarget = (): void => {
    if (!current() || !window.isVisible()) return;
    window.setPosition(x, y, false);
    bringToFront();
  };
  if (window.isVisible()) {
    window.setPosition(x, y, false);
    bringToFront();
  } else if (opaqueLaunchers.has(window)) {
    // Remote sessions use an opaque window without the fade, and parking it
    // off-screen there can keep it from ever appearing. Show it in place.
    window.setPosition(x, y, false);
    window.show();
    bringToFront();
  } else {
    // Windows fades a newly shown transparent window in over ~100 ms, which
    // looks like a flicker. Show it off-screen first so the fade finishes where
    // the user cannot see it, then move the fully opaque window into place.
    window.setPosition(-20000, -20000, false);
    window.show();
    setTimeout(showAtTarget, 120);
  }
}

const showGenerations = new WeakMap<BrowserWindow, number>();
