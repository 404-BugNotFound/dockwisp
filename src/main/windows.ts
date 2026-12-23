import { BrowserWindow, screen } from "electron";
import path from "node:path";
import type { LauncherRect } from "../core/launcher-geometry";

export const LAUNCHER_WIDTH = 720;
export const LAUNCHER_HEIGHT = 64;
export const SETTINGS_WIDTH = 1000;
export const SETTINGS_HEIGHT = 660;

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

/** Work areas of all displays in DIP, for the pure geometry helpers. */
export function launcherWorkAreas(): LauncherRect[] {
  return screen.getAllDisplays().map((display) => ({ ...display.workArea }));
}

/** Work area of the display under the cursor; the default position goes there. */
export function cursorWorkArea(): LauncherRect {
  return { ...screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea };
}

/**
 * Show the launcher at bounds planned by core/launcher-geometry. The size is
 * always set together with the position: on scaled displays setPosition alone
 * can round a frameless window's size up by a pixel.
 */
export function showLauncher(
  window: BrowserWindow,
  openSettings: boolean,
  target: LauncherRect,
  activate?: () => void | Promise<unknown>,
): void {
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
    window.setBounds(target);
    bringToFront();
  };
  if (window.isVisible()) {
    window.setBounds(target);
    bringToFront();
  } else if (opaqueLaunchers.has(window)) {
    // Remote sessions use an opaque window without the fade, and parking it
    // off-screen there can keep it from ever appearing. Show it in place.
    window.setBounds(target);
    window.show();
    bringToFront();
  } else {
    // Windows fades a newly shown transparent window in over ~100 ms, which
    // looks like a flicker. Show it off-screen first so the fade finishes where
    // the user cannot see it, then move the fully opaque window into place.
    window.setBounds({ ...target, x: -20000, y: -20000 });
    window.show();
    setTimeout(showAtTarget, 120);
  }
}

const showGenerations = new WeakMap<BrowserWindow, number>();
