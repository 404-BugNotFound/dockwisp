import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import readline from "node:readline";

export interface MiddleMouseEvent {
  type: "mouse";
  button: "middle";
  action: "down" | "up";
  x: number;
  y: number;
  time: number;
  process?: string;
  title?: string;
}

interface HelperResponse {
  type: "response";
  id: string;
  ok: boolean;
  sequence?: number;
  text?: string;
  error?: string;
  windows?: WindowInfo[];
  rects?: ScreenRect[];
  width?: number;
  height?: number;
  bltMs?: number;
  dibMs?: number;
  sendMs?: number;
  captureMode?: string;
  remote?: boolean;
  topmost?: boolean;
  hwnd?: string;
  title?: string;
  process?: string;
}

export interface CaptureResult {
  /** Raw top-down RGBA pixels, width * height * 4 bytes. */
  pixels: Buffer;
  width: number;
  height: number;
  /** Helper-side stage durations (ms) plus the end-to-end request time. */
  timings: { blt: number; dib: number; send: number; total: number };
  mode: "captureblt" | "srccopy-rdp";
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("capture transfer timed out")), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface ClipboardInfo {
  sequence: number;
  /** Executable of the process that has the clipboard open right now, if any. */
  holder: string;
  /** Executable of the process that last set the clipboard. */
  owner: string;
  /** Whether the helper could open the clipboard to read the details. */
  opened: boolean;
  exclude: boolean;
  viewerIgnore: boolean;
  /** CanIncludeInClipboardHistory DWORD, -1 when absent. */
  canInclude: number;
  /** CanUploadToCloudClipboard DWORD, -1 when absent. */
  canUpload: number;
  files: string[];
}

/** A clipboard image read by the helper: raw top-down BGRA or a PNG file. */
export interface ClipboardImageData {
  format: "bgra" | "png";
  width: number;
  height: number;
  data: Buffer;
  /** Helper-computed hash of `data` (empty from older builds). */
  hash: string;
}

export interface WindowInfo {
  hwnd: string;
  title: string;
  pid: number;
  process: string;
  topmost?: boolean;
}

/** Physical-pixel rectangle in virtual-screen coordinates. */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface HotkeyEvent {
  type: "hotkey";
  name: "launcher";
}

export class MouseHelper extends EventEmitter {
  private process: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private nextId = 1;
  private pending = new Map<
    string,
    { resolve: (response: HelperResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();

  constructor(private readonly executablePath: string) {
    super();
  }

  /** `args`: extra helper flags, e.g. `--dry-run` (no input hooks, no cursor changes) for smoke tests. */
  start(args: string[] = []): boolean {
    if (process.platform !== "win32" || !existsSync(this.executablePath)) return false;
    this.process = spawn(this.executablePath, args, { windowsHide: true, stdio: "pipe" });
    const lines = readline.createInterface({ input: this.process.stdout });
    lines.on("line", (line) => this.handleLine(line));
    this.process.stderr.on("data", (data) => this.emit("diagnostic", String(data)));
    this.process.on("exit", (code) => {
      this.process = null;
      this.ready = false;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`mouse helper exited (${code ?? "unknown"})`));
      }
      this.pending.clear();
      this.emit("exit", code);
    });
    return true;
  }

  async getClipboardSequence(): Promise<number> {
    const response = await this.request("seq");
    return response.sequence ?? 0;
  }

  async copySelection(): Promise<void> {
    const response = await this.request("copy");
    if (!response.ok) throw new Error(response.error ?? "copy simulation failed");
  }

  async copySelectionAlternate(): Promise<void> {
    const response = await this.request("copyinsert");
    if (!response.ok) throw new Error(response.error ?? "alternate copy simulation failed");
  }

  async readSelectedText(): Promise<string> {
    const response = await this.request("selection", [], 3_000);
    if (!response.ok) return "";
    return response.text ?? "";
  }

  /**
   * Whether a modifier or Space is still physically held. Null when the
   * helper is an older build without the command.
   */
  async hotkeyKeysDown(): Promise<boolean | null> {
    const response = (await this.request("keys", [], 800)) as HelperResponse & { down?: boolean };
    return response.ok && typeof response.down === "boolean" ? response.down : null;
  }

  async paste(): Promise<void> {
    const response = await this.request("paste");
    if (!response.ok) throw new Error(response.error ?? "paste simulation failed");
  }

  async setAltSpaceEnabled(enabled: boolean): Promise<void> {
    const response = await this.request("hotkey", [enabled ? "1" : "0"]);
    if (!response.ok) throw new Error(response.error ?? "hotkey configuration failed");
  }

  /**
   * Long right-press threshold in ms; 0 turns it off so the hook never holds
   * the right button back. The helper then emits {type:"rclick"} events.
   */
  async setRightLongPress(milliseconds: number): Promise<void> {
    const value = Math.max(0, Math.round(milliseconds));
    const response = await this.request("rclick", [String(value)]);
    if (!response.ok) throw new Error(response.error ?? "right long-press configuration failed");
  }

  async focusWindow(handle: bigint | number): Promise<boolean> {
    const response = await this.request("focus", [String(handle)], 1_000);
    return response.ok;
  }

  /** The current foreground window; null when unknown (older helper builds). */
  async getForegroundWindow(): Promise<{ hwnd: string; title: string; process: string } | null> {
    const response = await this.request("fg", [], 800);
    if (!response.ok || !response.hwnd || response.hwnd === "0") return null;
    return { hwnd: response.hwnd, title: response.title ?? "", process: response.process ?? "" };
  }

  /**
   * Clipboard privacy flags, CF_HDROP paths and the process holding the
   * clipboard open. Null when the helper is unavailable.
   */
  async getClipboardInfo(): Promise<ClipboardInfo | null> {
    const response = (await this.request("clipinfo", [], 1_500)) as HelperResponse & Partial<ClipboardInfo>;
    if (!response.ok) return null;
    return {
      sequence: response.sequence ?? 0,
      holder: typeof response.holder === "string" ? response.holder : "",
      owner: typeof response.owner === "string" ? response.owner : "",
      opened: response.opened === true,
      exclude: response.exclude === true,
      viewerIgnore: response.viewerIgnore === true,
      canInclude: typeof response.canInclude === "number" ? response.canInclude : -1,
      canUpload: typeof response.canUpload === "number" ? response.canUpload : -1,
      files: Array.isArray(response.files)
        ? response.files.filter((item): item is string => typeof item === "string")
        : [],
    };
  }

  /** Put files on the clipboard as an Explorer copy (CF_HDROP). */
  async setClipboardFiles(files: string[]): Promise<boolean> {
    const list = files.filter((file) => file && !file.includes("\n"));
    if (list.length === 0) return false;
    const hex = Buffer.from(list.join("\n"), "utf8").toString("hex");
    const response = await this.request("setfiles", [hex], 2_000);
    return response.ok;
  }

  /**
   * Read the clipboard image in the helper and stream it over a named pipe, so
   * the main thread never decodes a large bitmap. Images above `maxPixels` are
   * refused before any copy. Null when there is no image, it is too large, or
   * the helper is an older build without the command.
   */
  async readClipboardImage(maxPixels: number): Promise<ClipboardImageData | null> {
    const pipeName = `dockwisp-clip-${process.pid}-${randomBytes(8).toString("hex")}`;
    const server = createServer();
    const payload = new Promise<{ header: Buffer; body: Buffer }>((resolve, reject) => {
      server.once("connection", (socket) => {
        // Pixels are copied chunk by chunk into one buffer sized from the
        // header, so no single step copies the whole image on the main thread.
        const header = Buffer.alloc(16);
        let headerBytes = 0;
        let target: Buffer | null = null;
        const chunks: Buffer[] = [];
        let offset = 0;
        let sinceYield = 0;
        socket.on("data", (chunk: Buffer) => {
          // libuv drains many pipe completions per poll phase; pausing every
          // few MB lets timers and input events run in between.
          sinceYield += chunk.length;
          if (sinceYield >= 4 << 20) {
            sinceYield = 0;
            socket.pause();
            setTimeout(() => socket.resume(), 0);
          }
          let rest = chunk;
          if (headerBytes < 16) {
            const take = Math.min(16 - headerBytes, rest.length);
            rest.copy(header, headerBytes, 0, take);
            headerBytes += take;
            rest = rest.subarray(take);
            if (headerBytes === 16 && header.readUInt32LE(4) === 1) {
              target = Buffer.allocUnsafe(header.readUInt32LE(8) * header.readUInt32LE(12) * 4);
            }
          }
          if (rest.length === 0) return;
          if (target) {
            const room = target.length - offset;
            if (room > 0) rest.copy(target, offset, 0, Math.min(room, rest.length));
            offset += rest.length;
          } else {
            chunks.push(rest);
            offset += rest.length;
          }
        });
        socket.once("end", () => {
          if (headerBytes < 16 || header.toString("latin1", 0, 4) !== "DWCI") {
            reject(new Error("invalid clipboard image header"));
          } else if (target) {
            if (offset === target.length) resolve({ header, body: target });
            else reject(new Error(`clipboard image size mismatch (${offset}/${target.length})`));
          } else {
            resolve({ header, body: Buffer.concat(chunks) });
          }
        });
        socket.once("error", reject);
      });
      server.once("error", reject);
    });
    payload.catch(() => undefined);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(`\\\\.\\pipe\\${pipeName}`, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const response = (await this.request(
        "clipimage",
        [String(Math.max(1, Math.floor(maxPixels))), pipeName],
        5_000,
      )) as HelperResponse & { format?: string; hash?: string };
      if (!response.ok || (response.format !== "bgra" && response.format !== "png")) return null;
      const { header, body } = await withTimeout(payload, 3_000);
      const width = header.readUInt32LE(8);
      const height = header.readUInt32LE(12);
      if (response.format === "bgra" && body.length !== width * height * 4) return null;
      return { format: response.format, width, height, data: body, hash: response.hash ?? "" };
    } finally {
      server.close();
    }
  }

  /**
   * Keep a copy of every clipboard format inside the helper ("save"), put it
   * back ("restore") or discard it ("drop"). Used around the simulated copy of
   * the super panel so the main process never touches large clipboard images.
   */
  async clipboardSnapshot(mode: "save" | "restore" | "drop"): Promise<boolean> {
    const response = await this.request("clipsnap", [mode], 3_000);
    return response.ok;
  }

  async listWindows(): Promise<WindowInfo[]> {
    const response = await this.request("windows", [], 3_000);
    return response.ok && Array.isArray(response.windows) ? response.windows : [];
  }

  /**
   * Visible top-level window frames (DWM extended frame bounds, physical
   * pixels), ordered top to bottom in Z order. Windows owned by `excludePid`
   * are skipped.
   */
  async listWindowRects(excludePid = 0): Promise<ScreenRect[]> {
    const response = await this.request("winrects", [String(Math.max(0, Math.trunc(excludePid)))], 1_500);
    return response.ok && Array.isArray(response.rects) ? response.rects : [];
  }

  async media(action: "mute" | "up" | "down"): Promise<void> {
    const response = await this.request("media", [action]);
    if (!response.ok) throw new Error(response.error ?? "media key simulation failed");
  }

  /** Whether the session is shown over Remote Desktop right now; null when unknown. */
  async isRemoteSession(): Promise<boolean | null> {
    const response = await this.request("remote", [], 1_000);
    return response.ok && typeof response.remote === "boolean" ? response.remote : null;
  }

  /**
   * Start the eyedropper: the helper swaps in the pipette cursor, takes left
   * click, right click, Esc, the wheel and the arrow keys, and emits
   * `eyedropper` events (frame / pick / end). Ends by itself after
   * `timeoutMs` without input. Null when the helper does not know the command.
   */
  async startEyedropper(
    zoom: number,
    timeoutMs: number,
    session: number,
  ): Promise<{ cursor: boolean; already: boolean } | null> {
    const response = (await this.request(
      "eyedropper",
      ["start", String(Math.round(zoom)), String(Math.round(timeoutMs)), String(Math.round(session))],
      1_500,
    )) as HelperResponse & { cursor?: boolean; already?: boolean };
    if (!response.ok) return null;
    return { cursor: response.cursor === true, already: response.already === true };
  }

  /** Without `session` the helper ends whatever runs; with it, only that session. */
  async stopEyedropper(session?: number): Promise<void> {
    await this.request("eyedropper", session === undefined ? ["stop"] : ["stop", String(Math.round(session))], 1_500);
  }

  /**
   * After the helper died mid-eyedropper the pipette stays as the system
   * cursor; a one-shot helper run puts the user's cursors back. It only acts
   * when the helper's "cursor replaced" marker file is still there.
   */
  restoreCursorsAfterCrash(): void {
    if (process.platform !== "win32" || !existsSync(this.executablePath)) return;
    try {
      const child = spawn(this.executablePath, ["--restore-cursors"], { windowsHide: true, stdio: "ignore" });
      child.on("error", () => undefined);
      child.unref();
    } catch {
      // Best effort; the next helper start restores the cursors too.
    }
  }

  get running(): boolean {
    return this.process !== null && this.ready;
  }

  async prepareWindow(handle: bigint | number): Promise<boolean> {
    const response = await this.request("prepare", [String(handle)], 1_000);
    return response.ok;
  }

  /**
   * Pin or unpin a top-level window (always on top). Windows pinned this way
   * get a border overlay and are restored when the helper quits. Resolves with
   * ok:false (and an error code) instead of throwing when the helper refuses.
   */
  async setTopmost(
    target: bigint | "foreground",
    mode: "on" | "off" | "toggle",
  ): Promise<{ ok: boolean; topmost: boolean; hwnd: string; title: string; error?: string }> {
    const response = await this.request(
      "topmost",
      [target === "foreground" ? "fg" : String(target), mode],
      1_500,
    );
    return {
      ok: response.ok,
      topmost: response.topmost ?? false,
      hwnd: response.hwnd ?? "",
      title: response.title ?? "",
      ...(response.error ? { error: response.error } : {}),
    };
  }

  /**
   * Capture a physical-pixel rectangle of the virtual screen with GDI BitBlt.
   * The helper streams raw top-down RGBA pixels over a per-capture named pipe,
   * so nothing is written to disk. Coordinates must be physical pixels, i.e.
   * the result of screen.dipToScreenRect for the target display.
   */
  async captureScreen(
    x: number,
    y: number,
    width: number,
    height: number,
  ): Promise<CaptureResult | null> {
    const w = Math.round(width);
    const h = Math.round(height);
    if (w <= 0 || h <= 0) return null;
    const expected = w * h * 4;
    const pipeName = `dockwisp-shot-${process.pid}-${randomBytes(8).toString("hex")}`;
    const started = performance.now();

    let receivedAt = 0;
    const server = createServer();
    const pixels = new Promise<Buffer>((resolve, reject) => {
      server.once("connection", (socket) => {
        const target = Buffer.allocUnsafe(expected);
        let offset = 0;
        socket.on("data", (chunk: Buffer) => {
          const room = expected - offset;
          if (room > 0) chunk.copy(target, offset, 0, Math.min(room, chunk.length));
          offset += chunk.length;
        });
        socket.once("end", () => {
          receivedAt = performance.now();
          if (offset === expected) resolve(target);
          else reject(new Error(`capture size mismatch (${offset}/${expected})`));
        });
        socket.once("error", reject);
      });
      server.once("error", reject);
    });
    // Avoid an unhandled rejection when the request itself fails first.
    pixels.catch(() => undefined);

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(`\\\\.\\pipe\\${pipeName}`, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const response = await this.request(
        "capture",
        [String(Math.round(x)), String(Math.round(y)), String(w), String(h), pipeName],
        5_000,
      );
      if (!response.ok) throw new Error(`native screen capture failed: ${response.error ?? "unknown"}`);
      const data = await withTimeout(pixels, 2_000);
      return {
        pixels: data,
        width: w,
        height: h,
        timings: {
          blt: response.bltMs ?? 0,
          dib: response.dibMs ?? 0,
          send: response.sendMs ?? 0,
          total: Math.round((receivedAt || performance.now()) - started),
        },
        mode: response.captureMode === "srccopy-rdp" ? "srccopy-rdp" : "captureblt",
      };
    } finally {
      server.close();
    }
  }

  waitUntilReady(timeoutMs = 2_000): Promise<boolean> {
    if (this.ready) return Promise.resolve(true);
    if (!this.process) return Promise.resolve(false);
    return new Promise((resolve) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.off("ready", onReady);
        this.off("exit", onExit);
      };
      const onReady = () => {
        cleanup();
        resolve(true);
      };
      const onExit = () => {
        cleanup();
        resolve(false);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve(false);
      }, timeoutMs);
      this.once("ready", onReady);
      this.once("exit", onExit);
    });
  }

  stop(): void {
    const child = this.process;
    if (!child) return;
    child.stdin.write("quit 0\n");
    const timer = setTimeout(() => {
      if (!child.killed) child.kill();
    }, 500);
    timer.unref();
  }

  static resolveExecutable(isPackaged: boolean, resourcesPath: string): string {
    return isPackaged
      ? path.join(resourcesPath, "native", "mouse-hook.exe")
      : path.join(process.cwd(), "native", "bin", "mouse-hook.exe");
  }

  private request(
    command: string,
    args: string[] = [],
    timeoutMs = 2_000,
  ): Promise<HelperResponse> {
    if (!this.process) return Promise.reject(new Error("mouse helper is not running"));
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mouse helper ${command} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.process?.stdin.write(`${command} ${id}${args.length ? ` ${args.join(" ")}` : ""}\n`);
    });
  }

  private handleLine(line: string): void {
    try {
      const message = JSON.parse(line) as
        | MiddleMouseEvent
        | HotkeyEvent
        | HelperResponse
        | { type: string; error?: string };
      if (message.type === "ready") {
        this.ready = true;
        this.emit("ready");
        return;
      }
      if (message.type === "mouse") {
        this.emit("mouse", message as MiddleMouseEvent);
        return;
      }
      if (message.type === "hotkey") {
        this.emit("hotkey", message as HotkeyEvent);
        return;
      }
      if (message.type === "response") {
        const response = message as HelperResponse;
        const pending = this.pending.get(response.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(response.id);
        pending.resolve(response);
        return;
      }
      this.emit(message.type, message);
    } catch {
      this.emit("diagnostic", `invalid helper output: ${line}`);
    }
  }
}
