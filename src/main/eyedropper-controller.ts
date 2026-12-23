import { BrowserWindow, screen } from "electron";
import path from "node:path";
import { clampColor, type RgbColor } from "../core/color-format";
import {
  BUBBLE_SIZE,
  COPIED_SIZE,
  DEFAULT_EYEDROPPER_ZOOM,
  isEyedropperFrame,
  normalizeZoom,
  physicalToDip,
  placeBubble,
  type EyedropperFrame,
  type Point,
} from "../core/eyedropper-geometry";
import { EyedropperSessionTracker } from "../core/eyedropper-session";
import { diagLog } from "./diag-log";
import type { MouseHelper } from "./mouse-helper";

/** Why a session ended, as the helper reports it plus the Electron-side reasons. */
export type EyedropperEndReason =
  | "stop"
  | "cancel"
  | "picked"
  | "timeout"
  | "unreadable"
  | "session"
  | "exit"
  | "crash"
  | "display";

export interface EyedropperSession {
  /** Every pick; `continuous` is a Shift+click that keeps the session going. Returns the text that was copied. */
  onPick: (color: RgbColor, continuous: boolean) => string;
  onEnd: (reason: EyedropperEndReason) => void;
}

const BUBBLE = BUBBLE_SIZE;
const COPIED = COPIED_SIZE;
const COPIED_MS = 1_200;
const INACTIVITY_MS = 60_000;

interface HelperEyedropperEvent {
  type: "eyedropper";
  event: "frame" | "pick" | "end";
  /** The id Electron passed to `eyedropper start`. */
  session?: number;
  reason?: string;
  continuous?: boolean;
  x?: number;
  y?: number;
  r?: number;
  g?: number;
  b?: number;
}

const HELPER_REASONS = new Set<EyedropperEndReason>(["stop", "cancel", "picked", "timeout", "unreadable", "session", "exit"]);

/**
 * Live screen eyedropper. The native helper owns the cursor, the input and the
 * sampling; this side converts helper frames to DIP, moves an opaque,
 * unfocusable, click-through preview bubble next to the cursor and reports
 * picks. The bubble stays at least BUBBLE_GAP DIP from the cursor, outside
 * even the largest sample square, so it never shows up in its own samples.
 * It is deliberately not excluded from capture: Remote Desktop builds the
 * client's picture from a capture too, and an excluded window may show black
 * or not at all there.
 */
export class EyedropperController {
  private window: BrowserWindow | null = null;
  private readonly sessions: EyedropperSessionTracker<EyedropperSession>;
  private zoom: number = DEFAULT_EYEDROPPER_ZOOM;
  private lastCursor: Point | null = null;
  private shownBounds = "";
  private hideTimer: NodeJS.Timeout | null = null;
  private readonly onEvent = (message: HelperEyedropperEvent) => this.handleEvent(message);
  // Restores the cursors whether or not Electron still had a session.
  private readonly onExit = () => this.finish("crash", this.sessions.helperExited());
  private readonly onDisplays = () => {
    if (this.sessions.active) void this.stop("display");
  };

  constructor(private readonly helper: MouseHelper) {
    this.sessions = new EyedropperSessionTracker<EyedropperSession>(helper, (message) => diagLog("tools", message));
    helper.on("eyedropper", this.onEvent);
    helper.on("exit", this.onExit);
    screen.on("display-added", this.onDisplays);
    screen.on("display-removed", this.onDisplays);
  }

  get active(): boolean {
    return this.sessions.active;
  }

  /**
   * Start a session. False when the helper is missing, too old or refused;
   * the caller then falls back to the frozen full-screen picker.
   */
  async start(session: EyedropperSession): Promise<boolean> {
    if (this.sessions.active) await this.stop("stop");
    const started = await this.sessions.start(session, this.zoom, INACTIVITY_MS);
    if (!started) return false;
    if (!started.cursor) diagLog("tools", "eyedropper: pipette cursor unavailable, using the system cursor");
    this.clearHideTimer();
    this.ensureWindow();
    return true;
  }

  async stop(reason: EyedropperEndReason = "stop"): Promise<void> {
    const id = this.sessions.currentId;
    if (id === null) return;
    await this.helper.stopEyedropper(id).catch(() => undefined);
    // The helper's own "end" event normally finishes first; this covers a
    // helper that no longer answers.
    if (this.sessions.currentId === id) this.finish(reason, this.sessions.take());
  }

  dispose(): void {
    this.helper.off("eyedropper", this.onEvent);
    this.helper.off("exit", this.onExit);
    screen.off("display-added", this.onDisplays);
    screen.off("display-removed", this.onDisplays);
    const id = this.sessions.currentId;
    if (id !== null) void this.helper.stopEyedropper(id).catch(() => undefined);
    this.sessions.take();
    this.window?.destroy();
    this.window = null;
  }

  private handleEvent(message: HelperEyedropperEvent): void {
    const session = this.sessions.accept(message);
    if (!session) return;
    if (message.event === "frame") {
      if (isEyedropperFrame(message)) this.showFrame(message);
      return;
    }
    if (message.event === "pick") {
      const color = clampColor(message);
      const continuous = message.continuous === true;
      const copied = session.onPick(color, continuous);
      this.showCopied(color, copied, continuous);
      return;
    }
    if (message.event === "end") {
      const reason = HELPER_REASONS.has(message.reason as EyedropperEndReason) ? (message.reason as EyedropperEndReason) : "stop";
      this.finish(reason, this.sessions.take());
    }
  }

  private finish(reason: EyedropperEndReason, session: EyedropperSession | null): void {
    if (!session) return;
    this.lastCursor = null;
    // After a final pick the bubble keeps showing "已复制" for a moment.
    if (reason !== "picked" || !this.hideTimer) this.hideWindow();
    session.onEnd(reason);
  }

  private toDip(point: Point): { dip: Point; workArea: Electron.Rectangle } {
    let dip: Point;
    try {
      dip = screen.screenToDipPoint(point);
    } catch {
      const display = screen.getPrimaryDisplay();
      dip = physicalToDip(point, display);
    }
    return { dip, workArea: screen.getDisplayNearestPoint({ x: Math.round(dip.x), y: Math.round(dip.y) }).workArea };
  }

  private place(cursor: Point, size: { width: number; height: number }): void {
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    const { dip, workArea } = this.toDip(cursor);
    const spot = placeBubble(dip, size, workArea);
    const bounds = { x: spot.x, y: spot.y, width: size.width, height: size.height };
    const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
    if (key !== this.shownBounds) {
      window.setBounds(bounds);
      this.shownBounds = key;
    }
    if (!window.isVisible()) window.showInactive();
  }

  private showFrame(frame: EyedropperFrame): void {
    const window = this.ensureWindow();
    this.zoom = normalizeZoom(frame.zoom);
    this.lastCursor = { x: frame.x, y: frame.y };
    if (this.hideTimer) return; // "已复制" from a Shift+click is still showing.
    if (window.webContents.isLoading()) return;
    window.webContents.send("eyedropper:frame", frame);
    this.place(this.lastCursor, BUBBLE);
  }

  private showCopied(color: RgbColor, text: string, continuous: boolean): void {
    const window = this.ensureWindow();
    this.clearHideTimer();
    if (!window.webContents.isLoading()) window.webContents.send("eyedropper:copied", { ...color, text });
    const cursor = this.lastCursor;
    if (cursor) this.place(cursor, COPIED);
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      if (continuous && this.sessions.active) {
        // Back to the live loupe; the next frame redraws it.
        if (!window.isDestroyed()) window.webContents.send("eyedropper:live");
        this.shownBounds = "";
        return;
      }
      if (!this.sessions.active) this.hideWindow();
    }, continuous ? 700 : COPIED_MS);
  }

  private clearHideTimer(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  private hideWindow(): void {
    this.clearHideTimer();
    this.shownBounds = "";
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    window.hide();
    window.webContents.send("eyedropper:live");
  }

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window;
    // Opaque on purpose: transparent windows may never appear over Remote Desktop.
    const window = new BrowserWindow({
      ...BUBBLE,
      useContentSize: true,
      show: false,
      frame: false,
      transparent: false,
      backgroundColor: "#18191f",
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      roundedCorners: false,
      thickFrame: false,
      webPreferences: {
        preload: path.join(__dirname, "..", "preload", "eyedropper.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    window.setAlwaysOnTop(true, "screen-saver");
    window.setIgnoreMouseEvents(true);
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.on("closed", () => {
      if (this.window === window) this.window = null;
    });
    void window.loadFile(path.join(__dirname, "..", "renderer", "eyedropper", "index.html"));
    this.window = window;
    return window;
  }
}
