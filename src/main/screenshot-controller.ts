import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
} from "electron";
import { appendFile, mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { translateText } from "../translation/providers";
import { detectLanguage } from "../translation/language";
import { repairOcrSpacing } from "../core/ocr-words";
import { MouseHelper, type ScreenRect } from "./mouse-helper";
import { ocrResizeDimensions, recognizeImageFile, recognizeImageLayout, warmupOcr } from "./ocr";
import { SettingsStore } from "./settings";
import { PinWindowManager, type PinPayload } from "./pin-window";
import { LongCaptureSession, type LongCaptureRect } from "./long-capture";
import { RecordController, type OpenInVideoEditor, type RecordAudioMode } from "./record-controller";

const RECORD_AUDIO_MODES: ReadonlySet<string> = new Set(["none", "system", "system+mic"]);
// Wait after hiding the overlay so the compositor drops it before capture starts.
const RECORD_START_DELAY_MS = 150;

interface ScreenshotState {
  // Native captures send raw top-down RGBA pixels (no encoding, no file);
  // the desktopCapturer fallback sends a JPEG data URL.
  pixels?: Uint8Array;
  imageUrl?: string;
  width: number;
  height: number;
  scaleFactor: number;
  // Top-level window frames under the capture, topmost first, in image pixels
  // relative to the captured display. Empty when the helper is unavailable.
  windowRects: ImageRect[];
  // Cursor position at capture time, in image pixels (null if off-display).
  cursor: { x: number; y: number } | null;
  // Opened from the launcher's 录屏 entry: the renderer opens the record
  // panel as soon as a region is confirmed.
  recordIntent: boolean;
  // Opened as a picker: "color" picks one pixel, "qr" picks a region to decode.
  pickMode: PickMode | null;
}

export type PickMode = "color" | "qr";
export type PickResult =
  | { kind: "color"; r: number; g: number; b: number }
  | { kind: "qr"; pixels: Uint8Array; width: number; height: number };

interface ImageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CaptureOutput {
  pixels?: Uint8Array;
  imageUrl?: string;
  width: number;
  height: number;
  native: boolean;
  // Extra stage timings for the diagnostics log.
  detail: string;
}

// A short settle delay after hiding a *visible* launcher so the compositor
// drops it before the screenshot is taken. Skipped entirely when the launcher
// was already hidden (the common hotkey path), which is the main latency win.
const HIDE_DELAY_MS = 80;
const DATA_URL_PREFIX = /^data:image\/[a-z.+-]+;base64,/i;
// After show(), how long to wait for the renderer to confirm it painted a frame
// before moving the overlay on-screen anyway.
const PAINT_TIMEOUT_MS = 250;
// Hotkey triggers closer together than this are keyboard auto-repeat from a
// held key. Covers the Windows repeat delay (250–1000ms, default ~500ms).
const HOTKEY_REPEAT_GAP_MS = 1_100;
// Target languages the screenshot translate picker may request.
const SCREENSHOT_TARGETS = new Set(["zh-CN", "en", "ja", "ko"]);

/**
 * In-process cache of screenshot translations, oldest first (Map keeps
 * insertion order). Capturing the same screen again returns the same text
 * instead of a possibly different answer from the free translation service.
 */
const TRANSLATION_CACHE_LIMIT = 500;
const translationCache = new Map<string, string>();

/** A position to the right of every display, so a shown window is not visible. */
function offscreenOrigin(): { x: number; y: number } {
  const displays = screen.getAllDisplays();
  const right = Math.max(...displays.map((item) => item.bounds.x + item.bounds.width));
  const top = Math.min(...displays.map((item) => item.bounds.y));
  return { x: right + 200, y: top };
}

const wait = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const MAX_PICK_PIXELS = 8192 * 8192;

/** Validate what the overlay sends back from a color / QR pick. */
function parsePickResult(raw: unknown): PickResult | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (data.kind === "color") {
    const [r, g, b] = [data.r, data.g, data.b].map(Number);
    if (![r, g, b].every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) return null;
    return { kind: "color", r, g, b };
  }
  if (data.kind === "qr" && data.pixels instanceof Uint8Array) {
    const width = Number(data.width);
    const height = Number(data.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
    if (width * height > MAX_PICK_PIXELS || data.pixels.length !== width * height * 4) return null;
    return { kind: "qr", pixels: data.pixels, width, height };
  }
  return null;
}

const TIMING_LOG_MAX_BYTES = 256 * 1024;

/**
 * Per-capture stage timings, appended as one line to
 * `<userData>/logs/screenshot-timing.log` to diagnose slow opens (e.g. after
 * the app has been idle and Windows paged it out).
 */
class CaptureTiming {
  private readonly start = performance.now();
  private last = this.start;
  private readonly stages: string[] = [];

  constructor(private readonly previousOpenAt: number) {}

  mark(stage: string): void {
    const now = performance.now();
    this.stages.push(`${stage}=${Math.round(now - this.last)}`);
    this.last = now;
  }

  write(detail: string): void {
    const idleSeconds = this.previousOpenAt
      ? Math.round((Date.now() - this.previousOpenAt) / 1000)
      : -1;
    const line =
      `${new Date().toISOString()} total=${Math.round(performance.now() - this.start)}ms ` +
      `idle=${idleSeconds}s ${this.stages.join(" ")} ${detail}\n`;
    const directory = path.join(app.getPath("userData"), "logs");
    const file = path.join(directory, "screenshot-timing.log");
    void (async () => {
      try {
        await mkdir(directory, { recursive: true });
        const info = await stat(file).catch(() => null);
        if (info && info.size > TIMING_LOG_MAX_BYTES) await rename(file, `${file}.1`);
        await appendFile(file, line);
      } catch {
        // Diagnostics must never affect screenshots.
      }
    })();
  }
}

/** Zero-padded two-character number for the save-dialog default filename. */
function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function defaultSaveName(): string {
  const now = new Date();
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `Dockwisp-截图-${date}-${time}.png`;
}

/**
 * Owns the full-screen screenshot overlay: captures the display under the
 * cursor, shows a transparent selection window, and serves the copy / save /
 * OCR / translate actions the overlay invokes.
 *
 * The overlay window is created once (prewarmed) and reused: open() repositions
 * the hidden window over the active display, pushes fresh state, and shows it
 * once the renderer has repainted; close() hides it and tells the renderer to
 * reset, rather than destroying it. The window is only rebuilt if its render
 * process is gone. Capturing uses the native GDI helper (fast, no base64) and
 * falls back to desktopCapturer when the helper is unavailable.
 */
export class ScreenshotController {
  private overlay: BrowserWindow | null = null;
  // Resolves when the (reused) overlay's page has finished loading.
  private overlayLoaded: Promise<void> | null = null;
  private hotkey = "";
  private revealOverlay: (() => void) | null = null;
  private placeOverlay: (() => void) | null = null;
  private revealTimer: NodeJS.Timeout | null = null;
  // Guards against overlapping captures when the hotkey is pressed repeatedly.
  private captureToken = 0;
  private blurCloseArmed = false;
  private suppressBlurClose = false;
  private lastOpenAt = 0;
  private lastHotkeyAt = 0;
  // The display captured in the most recent open(); needed to map the overlay's
  // image-pixel coordinates back to DIP screen coordinates for pin / long shot.
  private captureDisplayInfo: Electron.Display | null = null;
  private pickHandler: ((result: PickResult) => void) | null = null;
  private pickCancel: (() => void) | null = null;
  private readonly pins = new PinWindowManager();
  private longSession: LongCaptureSession | null = null;
  private readonly recorder = new RecordController({
    onStateChange: () => this.sendRecordState(),
    getQuality: () => this.settings.get().recordQuality,
    openInVideoEditor: (filePath, opts) => this.recordOptions?.openInVideoEditor?.(filePath, opts),
  });

  constructor(
    private readonly getLauncher: () => BrowserWindow | null,
    private readonly settings: SettingsStore,
    private readonly helper?: MouseHelper,
    private readonly recordOptions?: { openInVideoEditor?: OpenInVideoEditor },
  ) {
    this.registerIpc();
    // Prewarm the overlay on the next tick so the first hotkey press does not
    // pay the window-creation + page-load cost.
    setTimeout(() => this.prewarm(), 1_500).unref();
  }

  /** Build and load the hidden overlay ahead of time if it does not exist yet. */
  prewarm(): void {
    if (process.platform !== "win32") return;
    try {
      this.ensureOverlay();
    } catch {
      // Best-effort warmup; capture() will retry on demand.
    }
    // The OCR worker is resident; load its models once at startup.
    warmupOcr(false);
  }

  /** Register the global screenshot hotkey; returns it on success, "" on failure. */
  registerHotkey(hotkey: string): string {
    const trimmed = (hotkey ?? "").trim();
    if (!trimmed) {
      this.hotkey = "";
      return "";
    }
    try {
      if (globalShortcut.register(trimmed, () => this.onHotkey())) {
        this.hotkey = trimmed;
        return trimmed;
      }
    } catch {
      // Invalid accelerator string: treat as a failed registration.
    }
    this.hotkey = "";
    return "";
  }

  /**
   * Holding the hotkey makes Windows auto-repeat it every ~30ms; each repeat
   * would restart the capture, so the overlay never appears until release.
   * Triggers that follow the previous one within HOTKEY_REPEAT_GAP_MS are
   * treated as auto-repeat and ignored. Closing the overlay clears the timer
   * (see closeOverlay), since a held key cannot outlive the overlay it opened.
   */
  private onHotkey(): void {
    const now = Date.now();
    const isRepeat = now - this.lastHotkeyAt < HOTKEY_REPEAT_GAP_MS;
    this.lastHotkeyAt = now;
    if (isRepeat) return;
    this.open(false);
  }

  /**
   * Start a capture. `hideLauncher` drops the launcher from the shot first; it
   * is set when the capture is started from inside the launcher. The global
   * hotkey leaves it alone so the launcher itself can be captured.
   */
  open(hideLauncher = false, recordIntent = false, pickMode: PickMode | null = null): void {
    const token = ++this.captureToken;
    if (!pickMode) this.dropPick(true);
    void this.capture(token, hideLauncher, recordIntent, pickMode).catch((error) => {
      this.dropPick(true);
      dialog.showErrorBox(
        pickMode === "color" ? "屏幕取色失败" : pickMode === "qr" ? "屏幕识别失败" : "截图失败",
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  /**
   * Reuse the capture overlay as a picker: the color picker reports the pixel
   * under a click, the QR picker reports the selected region's pixels.
   * `onCancel` runs when the overlay closes without a result.
   */
  openPicker(mode: PickMode, onResult: (result: PickResult) => void, onCancel?: () => void): void {
    this.dropPick(true);
    this.pickHandler = onResult;
    this.pickCancel = onCancel ?? null;
    this.open(true, false, mode);
  }

  private dropPick(cancelled: boolean): void {
    const cancel = this.pickCancel;
    this.pickHandler = null;
    this.pickCancel = null;
    if (cancelled && cancel) cancel();
  }

  /**
   * Launcher 录屏 entry. While a recording runs it stops it (which goes through
   * the save dialog); otherwise it opens the capture overlay with record
   * intent, so the record panel pops up once a region is chosen.
   */
  openForRecord(): void {
    if (this.recorder.isRecording()) {
      void this.recorder.stop();
      return;
    }
    this.open(true, true);
  }

  /** Create (if needed) the reusable hidden overlay window and start its load. */
  private ensureOverlay(): BrowserWindow {
    if (this.overlay && !this.overlay.isDestroyed()) return this.overlay;

    // Opaque on purpose: the overlay always paints a full-screen screenshot, and
    // a transparent full-screen window forces per-frame alpha composition on
    // Windows, which makes selection dragging lag behind the cursor.
    const overlay = new BrowserWindow({
      width: 100,
      height: 100,
      frame: false,
      transparent: false,
      backgroundColor: "#000000",
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      fullscreenable: false,
      hasShadow: false,
      roundedCorners: false,
      thickFrame: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "..", "preload", "screenshot.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Keep timers/decoding running while the reusable overlay is hidden so
        // the next capture is painted and ready without throttling delays.
        backgroundThrottling: false,
      },
    });
    overlay.setAlwaysOnTop(true, "screen-saver");
    if (this.helper) {
      // Disable the DWM show/hide animation so the overlay appears instantly.
      const handle = overlay.getNativeWindowHandle();
      const nativeHandle =
        handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
      void this.helper.prepareWindow(nativeHandle).catch(() => undefined);
    }
    overlay.on("closed", () => {
      if (this.overlay === overlay) {
        this.overlay = null;
        this.overlayLoaded = null;
      }
    });
    overlay.webContents.on("render-process-gone", () => {
      // The window is unusable once its renderer dies; drop it so the next
      // open() rebuilds a fresh overlay.
      this.overlay = null;
      this.overlayLoaded = null;
      if (!overlay.isDestroyed()) overlay.destroy();
    });
    overlay.on("blur", () => {
      // Clicking another window dismisses the screenshot overlay. Native save
      // dialogs also blur the window, so they temporarily suppress this.
      if (this.overlay !== overlay || !this.blurCloseArmed || this.suppressBlurClose) {
        return;
      }
      if (!overlay.isVisible()) return;
      if (overlay.webContents.isDevToolsOpened()) return;
      this.closeOverlay();
    });

    this.overlay = overlay;
    this.overlayLoaded = new Promise<void>((resolve) => {
      overlay.webContents.once("did-finish-load", () => resolve());
    });
    void overlay.loadFile(
      path.join(__dirname, "..", "renderer", "screenshot", "index.html"),
    );
    return overlay;
  }

  private async capture(
    token: number,
    hideLauncher: boolean,
    recordIntent = false,
    pickMode: PickMode | null = null,
  ): Promise<void> {
    const timing = new CaptureTiming(this.lastOpenAt);
    this.lastOpenAt = Date.now();
    // Opening the overlay supersedes any long-screenshot session in progress.
    if (this.longSession) {
      this.longSession.dispose();
      this.endLongCapture();
    }
    // No-op when the resident worker is already warm; restarts it if it died.
    warmupOcr();

    // If an overlay is already on screen (repeated trigger), reset it first so
    // we never capture a previous overlay or stack stale state.
    if (this.overlay && !this.overlay.isDestroyed() && this.overlay.isVisible()) {
      this.resetOverlay();
    }

    const launcher = this.getLauncher();
    const launcherVisible =
      hideLauncher &&
      !!launcher &&
      !launcher.isDestroyed() &&
      launcher.isVisible();
    if (launcherVisible) {
      launcher.hide();
      // Only wait when the launcher was actually on screen and must be dropped
      // from the capture; the hidden-launcher hotkey path skips this entirely.
      await wait(HIDE_DELAY_MS);
      if (token !== this.captureToken) return;
      timing.mark("hideLauncher");
    }

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.captureDisplayInfo = display;
    // Window frames for hover-to-select are fetched alongside the screenshot.
    const windowRectsPromise = this.listWindowRects();
    const capture = await this.captureDisplay(display);
    if (token !== this.captureToken) return;
    timing.mark(capture.native ? "captureGdi" : "captureFallback");
    const hover = this.toImageSpace(display, capture, await windowRectsPromise);
    if (token !== this.captureToken) return;

    const overlayExisted = !!this.overlay && !this.overlay.isDestroyed();
    const overlay = this.ensureOverlay();
    await this.overlayLoaded;
    if (token !== this.captureToken || overlay.isDestroyed()) return;
    timing.mark(overlayExisted ? "overlayReused" : "overlayCreated");

    // Keep the window hidden until the renderer has decoded + painted the new
    // image, so the user never sees a blank overlay or a stale previous frame.
    // It is then shown off-screen first: Chromium only presents a fresh frame
    // once the window is visible, and showing it in place would flash the
    // black window background for a frame. After that frame is painted the
    // window is moved on-screen and the renderer fades the dim layer in.
    const onscreen = {
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
    };
    const offscreen = { ...onscreen, ...offscreenOrigin() };
    overlay.setBounds(offscreen);
    overlay.setAlwaysOnTop(true, "screen-saver");
    this.blurCloseArmed = false;
    this.suppressBlurClose = false;

    const state: ScreenshotState = {
      ...(capture.pixels ? { pixels: capture.pixels } : { imageUrl: capture.imageUrl }),
      width: capture.width,
      height: capture.height,
      scaleFactor: display.scaleFactor,
      windowRects: hover.windowRects,
      cursor: hover.cursor,
      recordIntent,
      pickMode,
    };

    let placed = false;
    const place = (timedOut: boolean): void => {
      if (placed || overlay.isDestroyed() || token !== this.captureToken) return;
      placed = true;
      timing.mark(timedOut ? "paintTimeout" : "painted");
      if (this.revealTimer) {
        clearTimeout(this.revealTimer);
        this.revealTimer = null;
      }
      this.placeOverlay = null;
      overlay.setBounds(onscreen);
      overlay.focus();
      overlay.webContents.send("screenshot:revealed");
      timing.mark("shown");
      timing.write(`${capture.width}x${capture.height} ${capture.detail}`.trimEnd());
      // A background process may not be allowed to take the foreground from a
      // global hotkey; ask the native helper to activate the overlay.
      if (this.helper) {
        const handle = overlay.getNativeWindowHandle();
        const nativeHandle =
          handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
        void this.helper.focusWindow(nativeHandle).catch(() => undefined);
      }
      // Give focus a moment to settle before enabling blur-to-close.
      setTimeout(() => {
        if (this.overlay === overlay && !overlay.isDestroyed()) this.blurCloseArmed = true;
      }, 400);
    };

    let revealed = false;
    const reveal = (timedOut: boolean): void => {
      if (revealed || overlay.isDestroyed() || token !== this.captureToken) return;
      revealed = true;
      timing.mark(timedOut ? "readyTimeout" : "rendererReady");
      if (this.revealTimer) clearTimeout(this.revealTimer);
      this.revealOverlay = null;
      overlay.show();
      this.placeOverlay = () => place(false);
      overlay.webContents.send("screenshot:shown");
      this.revealTimer = setTimeout(() => place(true), PAINT_TIMEOUT_MS);
    };
    this.revealOverlay = () => reveal(false);
    overlay.webContents.send("screenshot:state", state);
    this.sendRecordState();
    timing.mark("stateSent");
    this.revealTimer = setTimeout(() => reveal(true), 1_000);
  }

  /** Window frames from the helper (physical pixels); empty on any failure. */
  private async listWindowRects(): Promise<ScreenRect[]> {
    if (!this.helper) return [];
    try {
      return await this.helper.listWindowRects(process.pid);
    } catch {
      return [];
    }
  }

  /**
   * Map physical-pixel window frames and the cursor into the overlay's image
   * pixel space (origin = captured display's top-left), clipped to the image.
   */
  private toImageSpace(
    display: Electron.Display,
    capture: CaptureOutput,
    rects: ScreenRect[],
  ): { windowRects: ImageRect[]; cursor: { x: number; y: number } | null } {
    const origin = screen.dipToScreenRect(null, display.bounds);
    // The fallback capture may not match the physical size exactly; scale.
    const sx = origin.width > 0 ? capture.width / origin.width : 1;
    const sy = origin.height > 0 ? capture.height / origin.height : 1;
    const windowRects: ImageRect[] = [];
    for (const rect of rects) {
      if (
        !rect ||
        !Number.isFinite(rect.x) ||
        !Number.isFinite(rect.y) ||
        !Number.isFinite(rect.width) ||
        !Number.isFinite(rect.height)
      ) {
        continue;
      }
      const left = Math.max(0, Math.round((rect.x - origin.x) * sx));
      const top = Math.max(0, Math.round((rect.y - origin.y) * sy));
      const right = Math.min(capture.width, Math.round((rect.x + rect.width - origin.x) * sx));
      const bottom = Math.min(capture.height, Math.round((rect.y + rect.height - origin.y) * sy));
      if (right - left < 1 || bottom - top < 1) continue;
      windowRects.push({ x: left, y: top, width: right - left, height: bottom - top });
    }
    const point = screen.dipToScreenPoint(screen.getCursorScreenPoint());
    const cx = (point.x - origin.x) * sx;
    const cy = (point.y - origin.y) * sy;
    const cursor =
      cx >= 0 && cy >= 0 && cx < capture.width && cy < capture.height
        ? { x: Math.round(cx), y: Math.round(cy) }
        : null;
    return { windowRects, cursor };
  }

  /**
   * Capture the given display. Prefers the native GDI helper (raw pixels over a
   * named pipe, no file, no encoding); falls back to desktopCapturer as a JPEG
   * data URL when the helper is unavailable or fails.
   */
  private async captureDisplay(display: Electron.Display): Promise<CaptureOutput> {
    let nativeFailure = "";
    if (this.helper) {
      try {
        // DIP bounds → physical pixels for the target display.
        const rect = screen.dipToScreenRect(null, display.bounds);
        const result = await this.helper.captureScreen(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
        if (result) {
          const { blt, dib, send, total } = result.timings;
          return {
            pixels: new Uint8Array(result.pixels.buffer, result.pixels.byteOffset, result.pixels.length),
            width: result.width,
            height: result.height,
            native: true,
            detail: `mode=${result.mode} blt=${blt} dib=${dib} pipe=${send} helper=${total}`,
          };
        }
        nativeFailure = "原生截图返回空结果";
      } catch (error) {
        nativeFailure = error instanceof Error ? error.message : String(error);
        // Fall through to desktopCapturer.
      }
    }

    // Fallback: desktopCapturer. Quality 90 keeps the payload reasonable.
    const thumbnailSize = {
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor),
    };
    let sources: Electron.DesktopCapturerSource[];
    try {
      sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize,
        fetchWindowIcons: false,
      });
    } catch (error) {
      const fallbackFailure = error instanceof Error ? error.message : String(error);
      throw new Error(
        `无法捕获远程桌面画面。原生捕获：${nativeFailure || "不可用"}；系统回退：${fallbackFailure}`,
      );
    }
    if (sources.length === 0) {
      throw new Error(
        `无法捕获远程桌面画面。原生捕获：${nativeFailure || "不可用"}；系统回退：没有可用的屏幕捕获源`,
      );
    }
    const source =
      sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
    const thumbnail = source.thumbnail;
    if (thumbnail.isEmpty()) {
      throw new Error(
        `无法捕获远程桌面画面。原生捕获：${nativeFailure || "不可用"}；系统回退：屏幕捕获返回空图像`,
      );
    }
    const size = thumbnail.getSize();
    return {
      imageUrl: `data:image/jpeg;base64,${thumbnail.toJPEG(90).toString("base64")}`,
      width: size.width,
      height: size.height,
      native: false,
      detail: nativeFailure ? `fallback=desktopCapturer nativeError=${nativeFailure}` : "fallback=desktopCapturer",
    };
  }

  /** Hide the overlay and reset the renderer's state without destroying it. */
  private resetOverlay(): void {
    this.revealOverlay = null;
    this.placeOverlay = null;
    this.blurCloseArmed = false;
    this.suppressBlurClose = false;
    if (this.revealTimer) {
      clearTimeout(this.revealTimer);
      this.revealTimer = null;
    }
    const overlay = this.overlay;
    if (overlay && !overlay.isDestroyed()) {
      if (overlay.isVisible()) overlay.hide();
      overlay.webContents.send("screenshot:reset");
    }
  }

  private closeOverlay(): void {
    this.resetOverlay();
    // A picker closed without sending a result was cancelled.
    this.dropPick(true);
    // The user dismissed the overlay, so the next hotkey press is a new press,
    // not auto-repeat from a held key; let it through immediately.
    this.lastHotkeyAt = 0;
  }

  /** True when the IPC call came from the live overlay window. */
  private fromOverlay(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
    return (
      this.overlay !== null &&
      !this.overlay.isDestroyed() &&
      event.sender === this.overlay.webContents
    );
  }

  private registerIpc(): void {
    ipcMain.on("screenshot:close", (event) => {
      if (this.fromOverlay(event)) this.closeOverlay();
    });

    ipcMain.on("screenshot:pick-result", (event, raw: unknown) => {
      if (!this.fromOverlay(event)) return;
      const handler = this.pickHandler;
      this.dropPick(false);
      this.closeOverlay();
      const result = parsePickResult(raw);
      if (handler && result) handler(result);
    });

    ipcMain.on("screenshot:ready", (event) => {
      if (this.fromOverlay(event)) this.revealOverlay?.();
    });

    ipcMain.on("screenshot:painted", (event) => {
      if (this.fromOverlay(event)) this.placeOverlay?.();
    });

    ipcMain.handle("screenshot:copy-image", async (event, dataUrl: unknown) => {
      if (!this.fromOverlay(event)) return false;
      const image = this.decodeImage(dataUrl);
      if (!image) throw new Error("无效的图片数据");
      clipboard.writeImage(image);
      return true;
    });

    ipcMain.handle("screenshot:copy-text", async (event, text: unknown) => {
      if (!this.fromOverlay(event)) return false;
      clipboard.writeText(typeof text === "string" ? text : "");
      return true;
    });

    ipcMain.handle("screenshot:save-image", async (event, dataUrl: unknown) => {
      if (!this.fromOverlay(event)) return null;
      const image = this.decodeImage(dataUrl);
      if (!image) throw new Error("无效的图片数据");
      const overlay = this.overlay;
      if (!overlay || overlay.isDestroyed()) return null;
      this.suppressBlurClose = true;
      try {
        const result = await dialog.showSaveDialog(overlay, {
          title: "保存截图",
          defaultPath: defaultSaveName(),
          filters: [{ name: "PNG 图片", extensions: ["png"] }],
        });
        if (result.canceled || !result.filePath) return null;
        await writeFile(result.filePath, image.toPNG());
        return result.filePath;
      } finally {
        this.suppressBlurClose = false;
      }
    });

    ipcMain.handle("screenshot:ocr", async (event, dataUrl: unknown) => {
      if (!this.fromOverlay(event)) return "";
      const image = this.decodeImage(dataUrl);
      if (!image) throw new Error("无效的图片数据");
      const temporary = path.join(
        tmpdir(),
        `dockwisp-ocr-${Date.now()}-${Math.random().toString(36).slice(2)}.png`,
      );
      const size = image.getSize();
      const resized = ocrResizeDimensions(size.width, size.height);
      const ocrImage = resized
        ? image.resize({ ...resized, quality: "best" })
        : image;
      await writeFile(temporary, ocrImage.toPNG());
      const timing = new CaptureTiming(0);
      try {
        const text = await recognizeImageFile(temporary);
        timing.mark("ocr");
        timing.write(`ocr ${size.width}x${size.height} chars=${text.length}`);
        return text;
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
    });

    ipcMain.handle("screenshot:translate", async (event, text: unknown) => {
      if (!this.fromOverlay(event)) throw new Error("请求来源无效");
      const source = typeof text === "string" ? text : "";
      const translation = this.settings.get().translation;
      const result = await translateText({
        text: source,
        provider: translation.provider,
        endpoint: translation.endpoint,
        apiKey: translation.apiKey,
      });
      return {
        translatedText: result.translatedText,
        sourceLanguage: result.sourceLanguage,
        targetLanguage: result.targetLanguage,
        provider: result.provider,
      };
    });

    ipcMain.handle("screenshot:ocr-layout", async (event, dataUrl: unknown) => {
      if (!this.fromOverlay(event)) return { text: "", lines: [] };
      const image = this.decodeImage(dataUrl);
      if (!image) throw new Error("无效的图片数据");
      const temporary = path.join(
        tmpdir(),
        `dockwisp-ocr-${Date.now()}-${Math.random().toString(36).slice(2)}.png`,
      );
      const size = image.getSize();
      const resized = ocrResizeDimensions(size.width, size.height);
      const ocrImage = resized ? image.resize({ ...resized, quality: "best" }) : image;
      // The OCR boxes come back in the (possibly upscaled) image's pixels, so
      // divide them back to the submitted image's coordinate space.
      const scaleX = resized ? size.width / resized.width : 1;
      const scaleY = resized ? size.height / resized.height : 1;
      await writeFile(temporary, ocrImage.toPNG());
      const timing = new CaptureTiming(0);
      try {
        const result = await recognizeImageLayout(temporary);
        timing.mark("ocr");
        timing.write(`ocr-layout ${size.width}x${size.height} lines=${result.lines.length}`);
        const scaleBox = (box: { x: number; y: number; width: number; height: number }) => ({
          x: box.x * scaleX,
          y: box.y * scaleY,
          width: box.width * scaleX,
          height: box.height * scaleY,
        });
        return {
          text: result.text,
          lines: result.lines.map((line) => ({
            text: line.text,
            box: scaleBox(line.box),
            items: (line.items ?? []).map((item) => ({
              text: item.text,
              box: scaleBox(item.box),
            })),
          })),
        };
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
    });

    ipcMain.handle(
      "screenshot:translate-batch",
      async (event, texts: unknown, target: unknown) => {
        if (!this.fromOverlay(event)) throw new Error("请求来源无效");
        const code =
          typeof target === "string" && SCREENSHOT_TARGETS.has(target) ? target : "zh-CN";
        return this.translateBatch(Array.isArray(texts) ? texts : [], code);
      },
    );

    ipcMain.handle("screenshot:pin", async (event, payload: unknown) => {
      if (!this.fromOverlay(event)) return false;
      const display = this.captureDisplayInfo;
      if (!display) return false;
      const data = (payload ?? {}) as Partial<PinPayload>;
      if (
        typeof data.dataUrl !== "string" ||
        typeof data.x !== "number" ||
        typeof data.y !== "number" ||
        typeof data.width !== "number" ||
        typeof data.height !== "number"
      ) {
        return false;
      }
      const created = this.pins.create(
        {
          dataUrl: data.dataUrl,
          x: data.x,
          y: data.y,
          width: data.width,
          height: data.height,
        },
        display,
      );
      // Pinning replaces the overlay: dismiss it so the pin stays on screen.
      if (created) this.closeOverlay();
      return created;
    });

    ipcMain.on("screenshot:long-start", (event, rect: unknown) => {
      if (!this.fromOverlay(event)) return;
      this.startLongCapture(rect);
    });

    ipcMain.on("screenshot:record-start", (event, payload: unknown) => {
      if (!this.fromOverlay(event)) return;
      void this.startRecording(payload);
    });

    ipcMain.on("screenshot:record-stop", (event) => {
      if (!this.fromOverlay(event)) return;
      this.closeOverlay();
      void this.recorder.stop();
    });
  }

  /** Push the current recording status to the overlay (no-op if it is gone). */
  private sendRecordState(): void {
    const overlay = this.overlay;
    if (!overlay || overlay.isDestroyed()) return;
    overlay.webContents.send("screenshot:record-state", this.recorder.status());
  }

  /**
   * Start a screen recording over the given region (image physical pixels,
   * relative to the capture display, same as long capture). The overlay is
   * closed first and capture begins only after it has had time to disappear.
   * RecordController shows its own errors, so failures are only swallowed here.
   */
  private async startRecording(payload: unknown): Promise<void> {
    const overlay = this.overlay;
    const display = this.captureDisplayInfo;
    if (!overlay || overlay.isDestroyed() || !display) return;

    const data = (payload ?? {}) as Partial<LongCaptureRect> & { audio?: unknown };
    const scale = display.scaleFactor || 1;
    const maxWidth = Math.round(display.bounds.width * scale);
    const maxHeight = Math.round(display.bounds.height * scale);
    const numbers = [data.x, data.y, data.width, data.height];
    if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) return;
    const x = Math.max(0, Math.round(data.x as number));
    const y = Math.max(0, Math.round(data.y as number));
    const width = Math.min(Math.round(data.width as number), maxWidth - x);
    const height = Math.min(Math.round(data.height as number), maxHeight - y);
    if (width < 2 || height < 2) return;
    const audio: RecordAudioMode =
      typeof data.audio === "string" && RECORD_AUDIO_MODES.has(data.audio)
        ? (data.audio as RecordAudioMode)
        : "none";

    if (this.recorder.isRecording()) {
      // The overlay shows 结束录制 while recording; treat a stale start as stop.
      this.closeOverlay();
      void this.recorder.stop();
      return;
    }

    this.closeOverlay();
    await new Promise((resolve) => setTimeout(resolve, RECORD_START_DELAY_MS));
    if (this.recorder.isRecording()) return;
    try {
      await this.recorder.start({ display, rect: { x, y, width, height }, audio });
    } catch {
      // RecordController already reported the error and cleaned up.
    }
  }

  /**
   * Translate several texts at once for the layout-OCR overlay into `target`
   * (default 简体中文). Each segment's language is detected on its own, so a
   * screenshot mixing Chinese and English translates only the English parts.
   * Segments already in the target language, or without any letters (numbers,
   * symbols), are skipped: they come back unchanged with `skipped[i]` set and
   * cost no network request. A segment that fails to translate also falls back
   * to its original text, and only a total failure throws. Concurrency is
   * capped at 3 and the output is index-aligned with the input.
   * `sourceLanguage` is the language of the translated segments, or "mixed"
   * when they differ, or "none" when every segment was skipped.
   */
  private async translateBatch(texts: unknown[], target: string): Promise<{
    translations: string[];
    skipped: boolean[];
    sourceLanguage: string;
    targetLanguage: string;
    provider: string;
  }> {
    const inputs = texts.map((item) => (typeof item === "string" ? item : ""));
    const translation = this.settings.get().translation;
    const providerName = translation.provider === "libretranslate" ? "LibreTranslate" : "MyMemory";

    const sources = inputs.map((text) => (/\p{L}/u.test(text) ? detectLanguage(text) : null));
    const skipped = sources.map((source) => source === null || source === target);
    const translations = inputs.slice();
    const indices = inputs.map((_, index) => index).filter((index) => !skipped[index]);
    const usedSources = new Set(indices.map((index) => sources[index] as string));
    const sourceLanguage =
      usedSources.size === 0 ? "none" : usedSources.size === 1 ? [...usedSources][0] : "mixed";
    let anySuccess = false;
    let firstError: Error | null = null;

    const CONCURRENCY = 3;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < indices.length) {
        const index = indices[cursor++];
        // OCR often splits or joins English words; fix that before translating.
        const text = repairOcrSpacing(inputs[index]);
        const source = sources[index] as string;
        const cacheKey = [translation.provider, translation.endpoint, source, target, text].join("\u0001");
        const cached = translationCache.get(cacheKey);
        if (cached !== undefined) {
          // Re-insert so the entry counts as most recently used.
          translationCache.delete(cacheKey);
          translationCache.set(cacheKey, cached);
          translations[index] = cached;
          anySuccess = true;
          continue;
        }
        try {
          const result = await translateText({
            text,
            provider: translation.provider,
            endpoint: translation.endpoint,
            apiKey: translation.apiKey,
            source,
            target,
          });
          translations[index] = result.translatedText;
          translationCache.set(cacheKey, result.translatedText);
          if (translationCache.size > TRANSLATION_CACHE_LIMIT) {
            translationCache.delete(translationCache.keys().next().value as string);
          }
          anySuccess = true;
        } catch (error) {
          skipped[index] = true;
          if (!firstError) firstError = error instanceof Error ? error : new Error(String(error));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, indices.length) }, worker));

    if (indices.length > 0 && !anySuccess && firstError) throw firstError;
    return {
      translations,
      skipped,
      sourceLanguage,
      targetLanguage: target,
      provider: providerName,
    };
  }

  /**
   * Begin a manual long screenshot over the given region (image physical
   * pixels, relative to the capture display). The overlay is hidden without a
   * reset so its selection state survives, then restored when the session
   * ends. Without a native helper the feature is unavailable, so the renderer
   * is simply told the capture was cancelled.
   */
  private startLongCapture(rect: unknown): void {
    const overlay = this.overlay;
    const display = this.captureDisplayInfo;
    if (!overlay || overlay.isDestroyed() || !display) return;

    const data = (rect ?? {}) as Partial<LongCaptureRect>;
    if (
      typeof data.x !== "number" ||
      typeof data.y !== "number" ||
      typeof data.width !== "number" ||
      typeof data.height !== "number" ||
      data.width < 1 ||
      data.height < 1
    ) {
      return;
    }

    if (!this.helper) {
      // No GDI helper: cannot stream frames. Leave the overlay as-is and tell
      // the renderer the long capture did not happen.
      overlay.webContents.send("screenshot:long-cancel");
      return;
    }

    if (this.longSession) {
      this.longSession.dispose();
      this.endLongCapture();
    }

    // Disarm blur-close and hide the overlay WITHOUT resetting the renderer so
    // the selection is still there when we come back.
    this.blurCloseArmed = false;
    this.suppressBlurClose = true;
    if (this.revealTimer) {
      clearTimeout(this.revealTimer);
      this.revealTimer = null;
    }
    if (overlay.isVisible()) overlay.hide();

    const escapeHandler = (): void => this.longSession?.cancel();
    try {
      globalShortcut.register("Escape", escapeHandler);
    } catch {
      // A failed Escape registration is non-fatal; the preview's 取消 still works.
    }

    const session = new LongCaptureSession(
      this.helper,
      display,
      { x: data.x, y: data.y, width: data.width, height: data.height },
      {
        onComplete: (result) => {
          this.endLongCapture();
          this.restoreOverlayAfterLong(overlay);
          if (!overlay.isDestroyed()) {
            overlay.webContents.send("screenshot:long-result", result);
          }
        },
        onCancel: () => {
          this.endLongCapture();
          this.restoreOverlayAfterLong(overlay);
          if (!overlay.isDestroyed()) overlay.webContents.send("screenshot:long-cancel");
        },
      },
    );
    this.longSession = session;
    session.start();
  }

  /** Clear the Escape shortcut and drop the finished long-capture session. */
  private endLongCapture(): void {
    this.longSession = null;
    try {
      globalShortcut.unregister("Escape");
    } catch {
      // Ignore: the shortcut may already be gone.
    }
  }

  /** Re-show the overlay over its display and re-arm blur-to-close. */
  private restoreOverlayAfterLong(overlay: BrowserWindow): void {
    if (this.overlay !== overlay || overlay.isDestroyed()) return;
    const display = this.captureDisplayInfo;
    if (display) {
      overlay.setBounds({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
      });
    }
    overlay.setAlwaysOnTop(true, "screen-saver");
    overlay.show();
    overlay.focus();
    if (this.helper) {
      const handle = overlay.getNativeWindowHandle();
      const nativeHandle =
        handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
      void this.helper.focusWindow(nativeHandle).catch(() => undefined);
    }
    this.suppressBlurClose = false;
    // Re-arm blur-close after focus settles, mirroring place().
    setTimeout(() => {
      if (this.overlay === overlay && !overlay.isDestroyed()) this.blurCloseArmed = true;
    }, 400);
  }

  /** Validate a data URL and turn it into a non-empty nativeImage, or null. */
  private decodeImage(dataUrl: unknown): Electron.NativeImage | null {
    if (typeof dataUrl !== "string" || !DATA_URL_PREFIX.test(dataUrl)) return null;
    const image = nativeImage.createFromDataURL(dataUrl);
    return image.isEmpty() ? null : image;
  }
}
