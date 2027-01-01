import { BrowserWindow, clipboard, ipcMain, nativeTheme, screen } from "electron";
import path from "node:path";
import { diagLog } from "./diag-log";
import { formatPageProblem, PageProblemLimiter, type PageProblem } from "./page-diagnostics";
import { SettingsStore } from "./settings";

export type ToolTheme = "light" | "dark";
export type ToolHandler = (payload: unknown, window: BrowserWindow) => unknown;

export interface ToolWindowOptions {
  /** Page name: src/renderer/tools/<page>.html. */
  page: string;
  title: string;
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
  frame?: boolean;
  transparent?: boolean;
  resizable?: boolean;
  alwaysOnTop?: boolean;
  skipTaskbar?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  handlers: Record<string, ToolHandler>;
  /** Diagnostic log for page errors: logs/<logName>.log. Defaults to "tools". */
  logName?: string;
  /** Never shown and never focusable (smoke test). */
  hidden?: boolean;
}

interface Entry {
  window: BrowserWindow;
  handlers: Record<string, ToolHandler>;
  state: unknown;
}

const entries = new Map<number, Entry>();
let ipcReady = false;
let settingsStore: SettingsStore | null = null;
const problemLimiter = new PageProblemLimiter();
export const UNKNOWN_METHOD = "未知操作：";

function logPageProblem(logName: string, problem: PageProblem): void {
  const text = formatPageProblem(problem);
  const line = problemLimiter.admit(text, Date.now(), `${logName} ${text}`);
  if (line) diagLog(logName, line);
}

/**
 * Log script errors, a failed preload or load, and a crashed renderer. Only
 * the error text and its file:line are logged, never page content.
 */
function watchPageProblems(window: BrowserWindow, page: string, logName: string): void {
  const contents = window.webContents;
  contents.on("console-message", (details) => {
    if (details.level !== "error") return;
    logPageProblem(logName, {
      page,
      kind: "console-error",
      message: details.message,
      source: details.sourceId,
      line: details.lineNumber,
    });
  });
  contents.on("preload-error", (_event, preloadPath, error) => {
    logPageProblem(logName, { page, kind: "preload-error", message: error.message, source: preloadPath });
  });
  contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 (ERR_ABORTED) is a load superseded by another one, not a failure.
    if (!isMainFrame || errorCode === -3) return;
    logPageProblem(logName, {
      page,
      kind: "load-failed",
      message: `${errorCode} ${errorDescription}`,
      source: validatedURL,
    });
  });
  contents.on("render-process-gone", (_event, details) => {
    logPageProblem(logName, {
      page,
      kind: "renderer-gone",
      message: `reason=${details.reason} exitCode=${details.exitCode}`,
    });
  });
}

export function resolveToolTheme(): ToolTheme {
  const preference = settingsStore?.get().theme ?? "system";
  if (preference === "system") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
  return preference;
}

/** Push the current theme to every open tool window. */
export function broadcastToolTheme(): void {
  const theme = resolveToolTheme();
  for (const { window } of entries.values()) {
    if (!window.isDestroyed()) window.webContents.send("tool:theme", theme);
  }
}

function entryFor(sender: Electron.WebContents): Entry | null {
  const entry = entries.get(sender.id);
  if (!entry || entry.window.isDestroyed() || entry.window.webContents !== sender) return null;
  return entry;
}

export function initToolWindows(settings: SettingsStore): void {
  settingsStore = settings;
  if (ipcReady) return;
  ipcReady = true;
  ipcMain.handle("tool:invoke", async (event, method: unknown, payload: unknown) => {
    const entry = entryFor(event.sender);
    if (!entry || typeof method !== "string") throw new Error("无效的窗口请求");
    if (method === "copy" && !entry.handlers.copy) {
      clipboard.writeText(typeof payload === "string" ? payload : "");
      return true;
    }
    if (method === "pin" && !entry.handlers.pin) {
      const pinned = !entry.window.isAlwaysOnTop();
      entry.window.setAlwaysOnTop(pinned);
      return pinned;
    }
    const handler = Object.prototype.hasOwnProperty.call(entry.handlers, method) ? entry.handlers[method] : null;
    if (!handler) throw new Error(`${UNKNOWN_METHOD}${method}`);
    return handler(payload, entry.window);
  });
  ipcMain.on("tool:close", (event) => entryFor(event.sender)?.window.close());
  ipcMain.on("tool:minimize", (event) => entryFor(event.sender)?.window.minimize());
  nativeTheme.on("updated", broadcastToolTheme);
}

function centeredBounds(width: number, height: number): { x: number; y: number; width: number; height: number } {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(width, Math.max(320, area.width - 40));
  const h = Math.min(height, Math.max(240, area.height - 40));
  return {
    x: Math.round(area.x + (area.width - w) / 2),
    y: Math.round(area.y + (area.height - h) / 2),
    width: w,
    height: h,
  };
}

/** Keep saved bounds only when they still overlap a connected display. */
function visibleBounds(bounds: ToolWindowOptions["bounds"]): ToolWindowOptions["bounds"] {
  if (!bounds) return undefined;
  const hit = screen.getAllDisplays().some(({ workArea: area }) =>
    bounds.x < area.x + area.width - 40 &&
    bounds.x + bounds.width > area.x + 40 &&
    bounds.y < area.y + area.height - 40 &&
    bounds.y >= area.y - 20,
  );
  return hit ? bounds : undefined;
}

/**
 * Create a sandboxed tool window. The page talks to main only through
 * `tool:invoke` with the handlers given here; `state` is (re)sent as
 * `tool:state` after every load and on `sendToolState`.
 */
export function createToolWindow(options: ToolWindowOptions, state: unknown): BrowserWindow {
  const theme = resolveToolTheme();
  const bounds = visibleBounds(options.bounds) ?? centeredBounds(options.width, options.height);
  const window = new BrowserWindow({
    ...bounds,
    minWidth: options.minWidth ?? 420,
    minHeight: options.minHeight ?? 320,
    show: false,
    frame: options.frame ?? true,
    transparent: options.transparent ?? false,
    resizable: options.resizable ?? true,
    hasShadow: !options.transparent,
    autoHideMenuBar: true,
    alwaysOnTop: options.alwaysOnTop ?? false,
    skipTaskbar: options.skipTaskbar ?? false,
    backgroundColor: options.transparent ? "#00000000" : theme === "dark" ? "#1b1c23" : "#f3f4f8",
    title: options.title,
    focusable: !options.hidden,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "tool.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const id = window.webContents.id;
  const entry: Entry = { window, handlers: options.handlers, state };
  entries.set(id, entry);
  window.on("closed", () => entries.delete(id));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  watchPageProblems(window, options.page, options.logName ?? "tools");
  window.webContents.on("did-finish-load", () => {
    if (window.isDestroyed()) return;
    window.webContents.send("tool:state", { theme: resolveToolTheme(), ...(entry.state as object) });
  });
  window.once("ready-to-show", () => {
    if (!window.isDestroyed() && !options.hidden) window.show();
  });
  void window.loadFile(path.join(__dirname, "..", "renderer", "tools", `${options.page}.html`));
  return window;
}

export function sendToolState(window: BrowserWindow, state: unknown): void {
  if (window.isDestroyed()) return;
  const entry = entries.get(window.webContents.id);
  if (entry) entry.state = state;
  window.webContents.send("tool:state", { theme: resolveToolTheme(), ...(state as object) });
}

export function focusWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** One reusable window per tool: reopening focuses it and pushes the new state. */
export class SingleToolWindow {
  private window: BrowserWindow | null = null;

  constructor(private readonly options: ToolWindowOptions) {}

  open(state: unknown = {}): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) {
      sendToolState(this.window, state);
      focusWindow(this.window);
      return this.window;
    }
    const window = createToolWindow(this.options, state);
    this.window = window;
    window.on("closed", () => {
      if (this.window === window) this.window = null;
    });
    return window;
  }

  get current(): BrowserWindow | null {
    return this.window && !this.window.isDestroyed() ? this.window : null;
  }

  /** Destroy the window so its renderer process exits and releases memory. */
  destroy(): void {
    const window = this.window;
    this.window = null;
    if (window && !window.isDestroyed()) window.destroy();
  }
}
