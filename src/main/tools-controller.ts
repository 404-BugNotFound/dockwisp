import { app, BrowserWindow, clipboard, dialog, nativeImage, Notification, safeStorage, screen, shell } from "electron";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import jsQR from "jsqr";
import QRCode from "qrcode";
import { planRenames, previewRename, type RenameRules, DEFAULT_RENAME_RULES } from "../core/batch-rename";
import { clampColor, colorFormats, normalizeColorFormatKey, type ColorFormatKey, type RgbColor } from "../core/color-format";
import { clampQuality, type CompressFormat, type ResizeOptions } from "../core/file-actions";
import { hashFile, isProcessableImage, processImage, type FileHashes, type ImageJob, type ImageJobResult } from "./file-actions";
import {
  buildEnvReadScript,
  buildEnvScript,
  envNameProblem,
  parseEnvJson,
  type EnvChange,
  type EnvScope,
} from "../core/env-vars";
import { formatJson, type JsonFormatOptions } from "../core/json-format";
import { testRegexSafely } from "../core/regex-tester";
import { normalizeNotes, NOTE_COLORS, NOTE_LIMIT, noteTitle, type StickyNote } from "../core/sticky-notes";
import type { PickResult, ScreenshotController } from "./screenshot-controller";
import type { EyedropperController } from "./eyedropper-controller";
import {
  createToolWindow,
  focusWindow,
  initToolWindows,
  resolveToolTheme,
  sendToolState,
  SingleToolWindow,
} from "./tool-windows";
import { SettingsStore } from "./settings";

const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];
const UAC_CANCELLED = 1223;
const RENAME_LIMIT = 2000;

function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

function runPowerShell(script: string, timeout = 15_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      [...POWERSHELL_ARGS, "-EncodedCommand", encodePowerShell(script)],
      { windowsHide: true, timeout, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });
}

function asString(value: unknown, limit = 2_000_000): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

/**
 * The small tool windows: color picker, QR code, regex / JSON, sticky notes,
 * environment variables and batch rename. Each is a sandboxed page under
 * src/renderer/tools talking to main through the generic tool:invoke bridge.
 */
export class ToolsController {
  private readonly color: SingleToolWindow;
  private readonly qr: SingleToolWindow;
  private readonly dev: SingleToolWindow;
  private readonly env: SingleToolWindow;
  private readonly rename: SingleToolWindow;
  private readonly ruler: SingleToolWindow;
  private readonly notesBoard: SingleToolWindow;
  private readonly fileTools: SingleToolWindow;
  private hashAbort: AbortController | null = null;
  private readonly noteWindows = new Map<string, BrowserWindow>();
  private notes: StickyNote[] = [];
  private notesLoaded: Promise<void> | null = null;
  private notesSaveTimer: NodeJS.Timeout | null = null;
  private colorHistory: string[] = [];

  constructor(
    private readonly settings: SettingsStore,
    private readonly screenshot: ScreenshotController,
    private readonly eyedropper: EyedropperController | null = null,
  ) {
    initToolWindows(settings);
    this.color = new SingleToolWindow({
      page: "color",
      title: "取色器",
      width: 360,
      height: 560,
      minWidth: 340,
      minHeight: 480,
      handlers: {
        pick: () => this.pickColor(),
        formats: (payload) => colorFormats(clampColor((payload ?? {}) as Record<string, unknown>)),
        setCopyFormat: (payload) => {
          this.settings.update({ colorCopyFormat: normalizeColorFormatKey(payload) });
          return this.copyFormat();
        },
      },
    });
    this.qr = new SingleToolWindow({
      page: "qrcode",
      title: "二维码",
      width: 720,
      height: 520,
      minWidth: 560,
      minHeight: 420,
      handlers: {
        generate: (payload) => this.generateQr(payload),
        scan: () => this.scanQr(),
        decodeImage: (payload) => this.decodeQrDataUrl(payload),
        readClipboardImage: () => {
          const image = clipboard.readImage();
          return image.isEmpty() ? null : image.toDataURL();
        },
        openUrl: async (payload) => {
          const url = asString(payload, 4_000);
          if (!/^https?:\/\//i.test(url)) throw new Error("只能打开 http/https 链接");
          await shell.openExternal(url);
          return true;
        },
        saveImage: (payload, window) => this.saveQrImage(payload, window),
        copyImage: (payload) => {
          const image = nativeImage.createFromDataURL(asString(payload));
          if (image.isEmpty()) throw new Error("无效的图片");
          clipboard.writeImage(image);
          return true;
        },
      },
    });
    this.dev = new SingleToolWindow({
      page: "devtools",
      title: "正则 / JSON",
      width: 1000,
      height: 680,
      minWidth: 680,
      minHeight: 460,
      handlers: {
        regex: (payload) => {
          const data = (payload ?? {}) as Record<string, unknown>;
          return testRegexSafely({
            pattern: asString(data.pattern, 20_000),
            flags: asString(data.flags, 10),
            text: asString(data.text),
            replacement: typeof data.replacement === "string" ? data.replacement.slice(0, 20_000) : null,
            limit: 2000,
          });
        },
        json: (payload) => {
          const data = (payload ?? {}) as Record<string, unknown>;
          const options: JsonFormatOptions = {
            mode: data.mode === "minify" ? "minify" : "format",
            indent: data.indent === "tab" ? "tab" : Number(data.indent) || 2,
            sortKeys: data.sortKeys === true,
          };
          return formatJson(asString(data.text, 20_000_000), options);
        },
        readClipboard: () => clipboard.readText(),
      },
    });
    this.env = new SingleToolWindow({
      page: "env",
      title: "环境变量",
      width: 980,
      height: 640,
      minWidth: 700,
      minHeight: 440,
      handlers: {
        list: (payload) => this.listEnv(payload === "system" ? "system" : "user"),
        apply: (payload) => this.applyEnv(payload),
      },
    });
    this.rename = new SingleToolWindow({
      page: "rename",
      title: "批量重命名",
      width: 1040,
      height: 660,
      minWidth: 760,
      minHeight: 460,
      handlers: {
        pickFiles: (_payload, window) => this.pickRenameFiles(window),
        preview: (payload) => {
          const data = (payload ?? {}) as Record<string, unknown>;
          const files = this.normalizeFileList(data.files);
          const rules = this.normalizeRules(data.rules);
          return previewRename(files.map((file) => path.basename(file)), rules);
        },
        apply: (payload) => this.applyRename(payload),
      },
    });
    this.ruler = new SingleToolWindow({
      page: "ruler",
      title: "屏幕尺子",
      width: 640,
      height: 96,
      minWidth: 160,
      minHeight: 60,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      handlers: {
        info: (_payload, window) => {
          const bounds = window.getBounds();
          const display = screen.getDisplayMatching(bounds);
          return { scaleFactor: display.scaleFactor, bounds };
        },
        rotate: (_payload, window) => {
          const bounds = window.getBounds();
          window.setMinimumSize(60, 60);
          window.setBounds({ x: bounds.x, y: bounds.y, width: bounds.height, height: bounds.width });
          return window.getBounds();
        },
        nudge: (payload, window) => {
          const data = (payload ?? {}) as Record<string, unknown>;
          const dx = Math.max(-50, Math.min(50, Math.round(Number(data.dx) || 0)));
          const dy = Math.max(-50, Math.min(50, Math.round(Number(data.dy) || 0)));
          const bounds = window.getBounds();
          window.setBounds({ ...bounds, x: bounds.x + dx, y: bounds.y + dy });
          return window.getBounds();
        },
        grow: (payload, window) => {
          const data = (payload ?? {}) as Record<string, unknown>;
          const delta = Math.max(-200, Math.min(200, Math.round(Number(data.delta) || 0)));
          const bounds = window.getBounds();
          if (bounds.height > bounds.width) {
            window.setBounds({ ...bounds, height: Math.max(120, Math.min(4000, bounds.height + delta)) });
          } else {
            window.setBounds({ ...bounds, width: Math.max(120, Math.min(4000, bounds.width + delta)) });
          }
          return window.getBounds();
        },
      },
    });
    this.notesBoard = new SingleToolWindow({
      page: "notes",
      title: "便签",
      width: 420,
      height: 560,
      minWidth: 340,
      minHeight: 380,
      handlers: this.noteHandlers(null),
    });
    this.fileTools = new SingleToolWindow({
      page: "files",
      title: "文件工具",
      width: 900,
      height: 620,
      minWidth: 640,
      minHeight: 420,
      handlers: {
        pickFiles: async (payload, window) => {
          const images = payload === "images";
          const result = await dialog.showOpenDialog(window, {
            title: images ? "选择图片" : "选择文件",
            properties: ["openFile", "multiSelections"],
            ...(images ? { filters: [{ name: "图片", extensions: ["jpg", "jpeg", "jfif", "png", "webp", "avif"] }] } : {}),
          });
          return result.canceled ? [] : result.filePaths;
        },
        hash: (payload, window) => this.hashFiles(payload, window),
        cancelHash: () => {
          this.hashAbort?.abort();
          return true;
        },
        images: (payload, window) => this.processImages(payload, window),
        reveal: (payload) => {
          const file = asString(payload, 4_000);
          if (path.isAbsolute(file)) shell.showItemInFolder(file);
          return true;
        },
      },
    });
  }

  openFileTools(tab: "hash" | "image", files: string[] = []): void {
    this.fileTools.open({ tab, files: this.normalizeFileList(files) });
  }

  private async hashFiles(payload: unknown, window: BrowserWindow): Promise<Array<{ file: string; size: number; hashes?: FileHashes; error?: string }>> {
    this.hashAbort?.abort();
    const abort = new AbortController();
    this.hashAbort = abort;
    const files = this.normalizeFileList(payload);
    const results = [];
    for (const [index, file] of files.entries()) {
      if (abort.signal.aborted) break;
      let size = 0;
      try {
        const info = await stat(file);
        if (!info.isFile()) throw new Error("不是文件");
        size = info.size;
        const hashes = await hashFile(
          file,
          (read) => {
            if (!window.isDestroyed()) window.webContents.send("tool:progress", { index, read, size });
          },
          abort.signal,
        );
        results.push({ file, size, hashes });
      } catch (error) {
        results.push({ file, size, error: (error as Error).message });
      }
    }
    if (this.hashAbort === abort) this.hashAbort = null;
    return results;
  }

  private async processImages(payload: unknown, window: BrowserWindow): Promise<ImageJobResult[]> {
    const data = (payload ?? {}) as Record<string, unknown>;
    const files = this.normalizeFileList(data.files).filter(isProcessableImage);
    const resizeRaw = (data.resize ?? {}) as Record<string, unknown>;
    const mode = ["none", "percent", "width", "height", "fit"].includes(String(resizeRaw.mode))
      ? (resizeRaw.mode as ResizeOptions["mode"])
      : "none";
    const job: ImageJob = {
      quality: clampQuality(data.quality),
      format: ["jpeg", "png", "webp", "avif"].includes(String(data.format)) ? (data.format as CompressFormat) : null,
      stripMetadata: data.stripMetadata !== false,
      resize: {
        mode,
        value: Number(resizeRaw.value) || undefined,
        maxWidth: Number(resizeRaw.maxWidth) || undefined,
        maxHeight: Number(resizeRaw.maxHeight) || undefined,
        enlarge: resizeRaw.enlarge === true,
      },
    };
    const results: ImageJobResult[] = [];
    for (const [index, file] of files.entries()) {
      try {
        results.push(await processImage(file, job));
      } catch (error) {
        results.push({ input: file, before: 0, error: (error as Error).message });
      }
      if (!window.isDestroyed()) window.webContents.send("tool:progress", { index: index + 1, total: files.length });
    }
    return results;
  }

  openColorPicker(): void {
    this.color.open({ history: this.colorHistory, copyFormat: this.copyFormat() });
  }

  /** Straight to the eyedropper; only a hint next to the cursor after the pick. */
  pickColorDirect(): void {
    this.pickColor(false);
  }

  openQrCode(text = ""): void {
    this.qr.open({ text });
  }

  scanQrDirect(): void {
    this.screenshot.openPicker("qr", (result) => {
      const text = this.decodePick(result);
      this.qr.open({ scanned: text ?? "", scanFailed: text === null });
    });
  }

  openDevTools(tab: "regex" | "json" = "regex", text = ""): void {
    this.dev.open({ tab, text });
  }

  openEnvEditor(): void {
    this.env.open({});
  }

  openBatchRename(files: string[] = []): void {
    this.rename.open({ files: this.normalizeFileList(files) });
  }

  openRuler(): void {
    this.ruler.open({});
  }

  async openNotes(): Promise<void> {
    await this.loadNotes();
    this.notesBoard.open({ notes: this.notes });
  }

  async newNote(text = ""): Promise<void> {
    await this.loadNotes();
    const note = this.createNote(text);
    this.openNoteWindow(note.id);
  }

  /** Reopen notes that were left pinned on screen when the app last quit. */
  async restorePinnedNotes(): Promise<void> {
    await this.loadNotes();
    for (const note of this.notes) if (note.pinned) this.openNoteWindow(note.id);
  }

  /** Write pending note edits before quitting (synchronous: the app is exiting). */
  flushSync(): void {
    if (!this.notesSaveTimer) return;
    clearTimeout(this.notesSaveTimer);
    this.notesSaveTimer = null;
    try {
      const file = this.notesFile;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, this.encodeNotes());
    } catch {
      // Nothing more can be done while quitting.
    }
  }

  private encodeNotes(): Buffer {
    const json = JSON.stringify(this.notes);
    return safeStorage.isEncryptionAvailable()
      ? Buffer.concat([Buffer.from("DWE1"), safeStorage.encryptString(json)])
      : Buffer.from(json, "utf8");
  }

  // ---------------------------------------------------------------- color

  /**
   * Screen color pick. Uses the live eyedropper when the helper supports it,
   * otherwise the frozen full-screen picker. `fromWindow`: started from the
   * color window, which comes back (without focus) after the pick.
   */
  private pickColor(fromWindow = true): boolean {
    const window = fromWindow ? this.color.current : null;
    window?.hide();
    const restoreWindow = () => {
      if (window && !window.isDestroyed()) window.showInactive();
    };
    const fallback = () =>
      this.screenshot.openPicker(
        "color",
        (result) => this.onColorPicked(result),
        () => {
          if (window && !window.isDestroyed()) focusWindow(window);
        },
      );
    if (!this.eyedropper) {
      fallback();
      return true;
    }
    let picked: RgbColor | null = null;
    void this.eyedropper
      .start({
        onPick: (color) => {
          picked = color;
          return this.rememberColor(color);
        },
        onEnd: (reason) => {
          if (reason === "unreadable") {
            this.eyedropperNotice("远程桌面窗口未显示，无法读取屏幕");
          }
          if (picked && window && !window.isDestroyed()) {
            sendToolState(window, { picked, history: this.colorHistory, copyFormat: this.copyFormat() });
          }
          if (window) restoreWindow();
        },
      })
      .then((started) => {
        if (!started) fallback();
      });
    return true;
  }

  private copyFormat(): ColorFormatKey {
    return this.settings.get().colorCopyFormat;
  }

  /** Copy a picked color in the chosen format, add it to the history; returns the copied text. */
  private rememberColor(color: RgbColor): string {
    const formats = colorFormats(color);
    this.colorHistory = [formats.hex, ...this.colorHistory.filter((item) => item !== formats.hex)].slice(0, 16);
    const text = formats[this.copyFormat()];
    clipboard.writeText(text);
    const window = this.color.current;
    if (window && window.isVisible()) {
      sendToolState(window, { history: this.colorHistory, copyFormat: this.copyFormat() });
    }
    return text;
  }

  private eyedropperNotice(message: string): void {
    const window = this.color.current;
    if (window && !window.isDestroyed()) {
      window.webContents.send("tool:state", { theme: resolveToolTheme(), notice: message });
      return;
    }
    // Non-blocking on purpose: a modal box would stall the main process,
    // including the reader of the helper's output.
    if (Notification.isSupported()) {
      new Notification({ title: "屏幕取色失败", body: message, silent: true }).show();
      return;
    }
    void dialog.showMessageBox({ type: "warning", title: "屏幕取色失败", message }).catch(() => undefined);
  }

  private onColorPicked(result: PickResult): void {
    if (result.kind !== "color") return;
    const color = { r: result.r, g: result.g, b: result.b };
    this.rememberColor(color);
    this.color.open({ picked: color, history: this.colorHistory, copyFormat: this.copyFormat() });
  }

  // ---------------------------------------------------------------- QR

  private async generateQr(payload: unknown): Promise<string> {
    const data = (payload ?? {}) as Record<string, unknown>;
    const text = asString(data.text, 4_000);
    if (!text) return "";
    const level = ["L", "M", "Q", "H"].includes(String(data.level)) ? (String(data.level) as "L" | "M" | "Q" | "H") : "M";
    const size = Math.max(128, Math.min(1024, Math.round(Number(data.size) || 320)));
    return QRCode.toDataURL(text, { errorCorrectionLevel: level, width: size, margin: 2 });
  }

  private scanQr(): boolean {
    const window = this.qr.current;
    window?.hide();
    this.screenshot.openPicker(
      "qr",
      (result) => {
        const text = this.decodePick(result);
        this.qr.open({ scanned: text ?? "", scanFailed: text === null });
      },
      () => {
        if (window && !window.isDestroyed()) focusWindow(window);
      },
    );
    return true;
  }

  private decodePick(result: PickResult): string | null {
    if (result.kind !== "qr") return null;
    const pixels = new Uint8ClampedArray(result.pixels.buffer, result.pixels.byteOffset, result.pixels.byteLength);
    return jsQR(pixels, result.width, result.height)?.data ?? null;
  }

  private decodeQrDataUrl(payload: unknown): string | null {
    let image = nativeImage.createFromDataURL(asString(payload, 40_000_000));
    if (image.isEmpty()) throw new Error("无法读取图片");
    const size = image.getSize();
    const longest = Math.max(size.width, size.height);
    if (longest > 2000) image = image.resize({ width: Math.round((size.width * 2000) / longest), quality: "best" });
    const { width, height } = image.getSize();
    // toBitmap is BGRA on Windows; jsQR wants RGBA.
    const bgra = image.toBitmap();
    const rgba = new Uint8ClampedArray(bgra.length);
    for (let index = 0; index < bgra.length; index += 4) {
      rgba[index] = bgra[index + 2];
      rgba[index + 1] = bgra[index + 1];
      rgba[index + 2] = bgra[index];
      rgba[index + 3] = bgra[index + 3];
    }
    return jsQR(rgba, width, height)?.data ?? null;
  }

  private async saveQrImage(payload: unknown, window: BrowserWindow): Promise<string | null> {
    const image = nativeImage.createFromDataURL(asString(payload));
    if (image.isEmpty()) throw new Error("无效的图片");
    const result = await dialog.showSaveDialog(window, {
      title: "保存二维码",
      defaultPath: path.join(app.getPath("pictures"), "qrcode.png"),
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, image.toPNG());
    return result.filePath;
  }

  // ---------------------------------------------------------------- env

  private async listEnv(scope: EnvScope): Promise<{ scope: EnvScope; variables: ReturnType<typeof parseEnvJson> }> {
    const { code, stdout, stderr } = await runPowerShell(buildEnvReadScript(scope));
    if (code !== 0) throw new Error(stderr.trim() || "读取环境变量失败");
    return { scope, variables: parseEnvJson(stdout) };
  }

  private normalizeChanges(raw: unknown): EnvChange[] {
    if (!Array.isArray(raw)) return [];
    const changes: EnvChange[] = [];
    for (const item of raw.slice(0, 500)) {
      if (!item || typeof item !== "object") continue;
      const data = item as Record<string, unknown>;
      const name = asString(data.name, 300).trim();
      if (envNameProblem(name)) throw new Error(`无效的变量名：${name || "(空)"}`);
      const value = data.value === null ? null : asString(data.value, 32_767);
      changes.push({ name, value, expand: data.expand === true });
    }
    return changes;
  }

  /**
   * User variables are written directly to HKCU. System variables need admin
   * rights: the same script runs in one elevated PowerShell behind a UAC
   * prompt, and the scope is re-read afterwards to report what happened.
   */
  private async applyEnv(payload: unknown): Promise<{ ok: boolean; message: string }> {
    const data = (payload ?? {}) as Record<string, unknown>;
    const scope: EnvScope = data.scope === "system" ? "system" : "user";
    const changes = this.normalizeChanges(data.changes);
    if (changes.length === 0) return { ok: true, message: "没有需要保存的修改" };
    const script = buildEnvScript(scope, changes);
    if (scope === "user") {
      const { code, stderr } = await runPowerShell(script, 30_000);
      if (code !== 0) return { ok: false, message: stderr.trim() || "保存失败" };
      return { ok: true, message: `已保存 ${changes.length} 项用户变量，新打开的程序生效` };
    }
    const argList = [...POWERSHELL_ARGS, "-WindowStyle", "Hidden", "-EncodedCommand", encodePowerShell(script)]
      .map((arg) => `'${arg.replace(/'/g, "''")}'`)
      .join(",");
    const launcher =
      "$ErrorActionPreference='Stop';" +
      `try { $p = Start-Process -FilePath 'powershell.exe' -ArgumentList ${argList} -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode }` +
      ` catch { exit ${UAC_CANCELLED} }`;
    const { code } = await runPowerShell(launcher, 180_000);
    if (code === UAC_CANCELLED) return { ok: false, message: "已取消管理员授权" };
    if (code !== 0) return { ok: false, message: `保存系统变量失败（退出码 ${code}）` };
    return { ok: true, message: `已保存 ${changes.length} 项系统变量，新打开的程序生效` };
  }

  // ---------------------------------------------------------------- rename

  private normalizeFileList(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const files: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string" || !path.isAbsolute(item)) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      files.push(item);
      if (files.length >= RENAME_LIMIT) break;
    }
    return files;
  }

  private normalizeRules(raw: unknown): RenameRules {
    const data = (raw ?? {}) as Record<string, unknown>;
    const text = (key: keyof RenameRules) => asString(data[key], 500);
    const number = (key: keyof RenameRules, fallback: number) =>
      Number.isFinite(Number(data[key])) ? Math.round(Number(data[key])) : fallback;
    const caseMode = ["keep", "lower", "upper", "title"].includes(String(data.caseMode))
      ? (data.caseMode as RenameRules["caseMode"])
      : "keep";
    return {
      ...DEFAULT_RENAME_RULES,
      find: text("find"),
      replace: text("replace"),
      useRegex: data.useRegex === true,
      caseSensitive: data.caseSensitive === true,
      prefix: text("prefix"),
      suffix: text("suffix"),
      extension: text("extension"),
      changeExtension: data.changeExtension === true,
      caseMode,
      template: text("template"),
      start: number("start", 1),
      step: number("step", 1),
      pad: number("pad", 0),
    };
  }

  private async pickRenameFiles(window: BrowserWindow): Promise<string[]> {
    const result = await dialog.showOpenDialog(window, {
      title: "选择要重命名的文件",
      properties: ["openFile", "multiSelections"],
    });
    return result.canceled ? [] : result.filePaths;
  }

  /**
   * Rename every file whose preview has no problem. Renames are grouped by
   * folder and ordered by planRenames so a chain (a→b, b→c) or swap never
   * overwrites a file; a target that already exists outside the batch is
   * skipped. Returns the new full paths so the window can keep working.
   */
  private async applyRename(payload: unknown): Promise<{ files: string[]; renamed: number; failed: string[] }> {
    const data = (payload ?? {}) as Record<string, unknown>;
    const files = this.normalizeFileList(data.files);
    const rules = this.normalizeRules(data.rules);
    const preview = previewRename(files.map((file) => path.basename(file)), rules);
    const failed: string[] = [];
    const nextPaths = [...files];
    const byFolder = new Map<string, Array<{ index: number; from: string; to: string }>>();
    preview.forEach((row, index) => {
      if (!row.changed) return;
      if (row.problem) {
        failed.push(`${row.from}：${row.problem}`);
        return;
      }
      const folder = path.dirname(files[index]);
      const list = byFolder.get(folder) ?? [];
      list.push({ index, from: row.from, to: row.to });
      byFolder.set(folder, list);
    });
    let renamed = 0;
    for (const [folder, list] of byFolder) {
      const sources = new Set(list.map((item) => item.from.toLowerCase()));
      const ready = [];
      for (const item of list) {
        const target = path.join(folder, item.to);
        // Another file (not part of this batch, not the same file in a different case) already has the name.
        if (!sources.has(item.to.toLowerCase()) && existsSync(target)) {
          failed.push(`${item.from}：目标已存在`);
          continue;
        }
        ready.push(item);
      }
      const token = randomBytes(4).toString("hex");
      const steps = planRenames(ready, (n) => `.dockwisp-rename-${token}-${n}`);
      for (const step of steps) {
        try {
          await rename(path.join(folder, step.from), path.join(folder, step.to));
        } catch (error) {
          failed.push(`${step.from}：${(error as Error).message}`);
        }
      }
      for (const item of ready) {
        if (existsSync(path.join(folder, item.to))) {
          nextPaths[item.index] = path.join(folder, item.to);
          renamed += 1;
        }
      }
    }
    return { files: nextPaths, renamed, failed };
  }

  // ---------------------------------------------------------------- notes

  private get notesFile(): string {
    return path.join(app.getPath("userData"), "notes", "notes.json");
  }

  private loadNotes(): Promise<void> {
    this.notesLoaded ??= (async () => {
      try {
        const raw = await readFile(this.notesFile);
        let text: string;
        if (raw.subarray(0, 4).toString() === "DWE1") {
          text = safeStorage.decryptString(raw.subarray(4));
        } else {
          text = raw.toString("utf8");
        }
        this.notes = normalizeNotes(JSON.parse(text));
      } catch {
        this.notes = [];
      }
    })();
    return this.notesLoaded;
  }

  private scheduleSave(): void {
    if (this.notesSaveTimer) clearTimeout(this.notesSaveTimer);
    this.notesSaveTimer = setTimeout(() => {
      this.notesSaveTimer = null;
      void this.saveNotes();
    }, 400);
  }

  private async saveNotes(): Promise<void> {
    try {
      const file = this.notesFile;
      await mkdir(path.dirname(file), { recursive: true });
      const body = this.encodeNotes();
      const temp = `${file}.tmp`;
      await writeFile(temp, body);
      await rename(temp, file);
    } catch {
      // Keep notes in memory; the next edit retries.
    }
  }

  private createNote(text: string): StickyNote {
    if (this.notes.length >= NOTE_LIMIT) throw new Error(`便签最多 ${NOTE_LIMIT} 张`);
    const note: StickyNote = {
      id: `n${Date.now().toString(36)}${randomBytes(3).toString("hex")}`,
      text: text.slice(0, 100_000),
      color: NOTE_COLORS[this.notes.length % NOTE_COLORS.length],
      pinned: false,
      updatedAt: Date.now(),
    };
    this.notes.unshift(note);
    this.scheduleSave();
    this.broadcastNotes();
    return note;
  }

  private broadcastNotes(): void {
    const board = this.notesBoard.current;
    if (board) sendToolState(board, { notes: this.notes });
  }

  private updateNote(id: string, patch: Partial<StickyNote>): StickyNote | null {
    const note = this.notes.find((item) => item.id === id);
    if (!note) return null;
    if (typeof patch.text === "string") note.text = patch.text.slice(0, 100_000);
    if (typeof patch.color === "string" && NOTE_COLORS.includes(patch.color)) note.color = patch.color;
    if (typeof patch.pinned === "boolean") note.pinned = patch.pinned;
    if (patch.bounds) note.bounds = patch.bounds;
    note.updatedAt = Date.now();
    this.scheduleSave();
    return note;
  }

  private noteHandlers(noteId: string | null): Record<string, (payload: unknown, window: BrowserWindow) => unknown> {
    return {
      list: async () => {
        await this.loadNotes();
        return this.notes;
      },
      create: async (payload) => {
        await this.loadNotes();
        const note = this.createNote(asString(payload, 100_000));
        this.openNoteWindow(note.id);
        return note;
      },
      open: (payload) => {
        this.openNoteWindow(asString(payload, 80));
        return true;
      },
      get: async () => {
        await this.loadNotes();
        return noteId ? (this.notes.find((note) => note.id === noteId) ?? null) : null;
      },
      update: (payload, window) => {
        const data = (payload ?? {}) as Record<string, unknown>;
        const id = noteId ?? asString(data.id, 80);
        const note = this.updateNote(id, {
          text: typeof data.text === "string" ? data.text : undefined,
          color: typeof data.color === "string" ? data.color : undefined,
        });
        if (note && noteId) window.setTitle(noteTitle(note.text));
        this.broadcastNotes();
        return note;
      },
      pin: (_payload, window) => {
        if (!noteId) {
          const pinned = !window.isAlwaysOnTop();
          window.setAlwaysOnTop(pinned);
          return pinned;
        }
        const pinned = !window.isAlwaysOnTop();
        window.setAlwaysOnTop(pinned, "floating");
        this.updateNote(noteId, { pinned });
        this.broadcastNotes();
        return pinned;
      },
      remove: async (payload) => {
        const id = noteId ?? asString(payload, 80);
        const note = this.notes.find((item) => item.id === id);
        if (!note) return false;
        // Notes with content need a confirmation; the renderer asks first, main confirms again for safety.
        if (note.text.trim()) {
          const parent = noteId ? this.noteWindows.get(noteId) : this.notesBoard.current;
          const options = {
            type: "warning" as const,
            buttons: ["删除", "取消"],
            defaultId: 1,
            cancelId: 1,
            title: "删除便签",
            message: `删除便签“${noteTitle(note.text)}”？`,
            detail: "删除后无法恢复。",
          };
          const { response } = parent && !parent.isDestroyed()
            ? await dialog.showMessageBox(parent, options)
            : await dialog.showMessageBox(options);
          if (response !== 0) return false;
        }
        this.notes = this.notes.filter((item) => item.id !== id);
        this.scheduleSave();
        const window = this.noteWindows.get(id);
        if (window && !window.isDestroyed()) window.close();
        this.broadcastNotes();
        return true;
      },
    };
  }

  private openNoteWindow(id: string): void {
    const existing = this.noteWindows.get(id);
    if (existing && !existing.isDestroyed()) {
      focusWindow(existing);
      return;
    }
    const note = this.notes.find((item) => item.id === id);
    if (!note) return;
    const offset = (this.noteWindows.size % 8) * 24;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const window = createToolWindow(
      {
        page: "note",
        title: noteTitle(note.text),
        width: 300,
        height: 300,
        minWidth: 200,
        minHeight: 160,
        frame: false,
        bounds: note.bounds ?? { x: area.x + area.width - 340 - offset, y: area.y + 60 + offset, width: 300, height: 300 },
        alwaysOnTop: note.pinned,
        handlers: this.noteHandlers(id),
      },
      { id },
    );
    if (note.pinned) window.setAlwaysOnTop(true, "floating");
    this.noteWindows.set(id, window);
    const remember = () => {
      if (window.isDestroyed() || window.isMinimized()) return;
      this.updateNote(id, { bounds: window.getBounds() });
    };
    window.on("moved", remember);
    window.on("resized", remember);
    window.on("closed", () => {
      if (this.noteWindows.get(id) === window) this.noteWindows.delete(id);
    });
  }
}
