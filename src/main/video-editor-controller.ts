import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  screen,
  session,
  shell,
} from "electron";
import { createReadStream, existsSync, rmSync, statSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { diagLog } from "./diag-log";
import {
  buildExportArgs,
  locateFfmpeg,
  probeMedia,
  progressPercent,
  runExport,
  verifyFfmpeg,
  type FfmpegStatus,
  type MediaInfo,
  type RunningExport,
  type VideoExportJob,
  type VideoMask,
} from "./ffmpeg";
import { SettingsStore } from "./settings";

export const MEDIA_SCHEME = "dockwisp-media";
const PARTITION = "dockwisp-video-editor";
const FFMPEG_DOWNLOAD_URL = "https://www.gyan.dev/ffmpeg/builds/";

export const VIDEO_EXTENSIONS = ["mp4", "webm", "mkv", "mov", "avi", "m4v", "flv", "wmv", "ts"];
const MEDIA_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, "mp3", "m4a", "aac", "wav", "ogg", "flac", "opus"]);

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  flv: "video/x-flv",
  wmv: "video/x-ms-wmv",
  ts: "video/mp2t",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  opus: "audio/ogg",
};

function extOf(filePath: string): string {
  return path.extname(filePath).slice(1).toLowerCase();
}

/** True for files the launcher should offer to open in the video toolbox. */
export function isVideoFile(filePath: string): boolean {
  return VIDEO_EXTENSIONS.includes(extOf(filePath));
}

/** Must run before app "ready". */
export function registerVideoMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
    },
  ]);
}

function normalizeKey(filePath: string): string {
  return path.resolve(filePath).toLowerCase();
}

function parseRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return "invalid";
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (start >= size || end < start) return "invalid";
  return { start, end };
}

function sanitizeMasks(value: unknown): VideoMask[] {
  if (!Array.isArray(value)) return [];
  const masks: VideoMask[] = [];
  for (const item of value) {
    const raw = (item ?? {}) as Record<string, unknown>;
    const n = (key: string) => (typeof raw[key] === "number" && Number.isFinite(raw[key]) ? (raw[key] as number) : NaN);
    const mask: VideoMask = {
      x: n("x"),
      y: n("y"),
      width: n("width"),
      height: n("height"),
      mode: raw.mode === "blur" ? "blur" : "mosaic",
    };
    if ([mask.x, mask.y, mask.width, mask.height].some((v) => Number.isNaN(v))) continue;
    if (!Number.isNaN(n("strength"))) mask.strength = n("strength");
    if (!Number.isNaN(n("start"))) mask.start = n("start");
    if (!Number.isNaN(n("end"))) mask.end = n("end");
    masks.push(mask);
  }
  return masks;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function sanitizeJob(payload: unknown): VideoExportJob | null {
  const raw = (payload ?? {}) as Record<string, unknown>;
  if (typeof raw.input !== "string" || !raw.input) return null;
  const format = raw.format === "gif" || raw.format === "mp3" ? raw.format : raw.format === "mp4" ? "mp4" : null;
  if (!format) return null;
  const job: VideoExportJob = { input: raw.input, format };
  const trim = (raw.trim ?? null) as Record<string, unknown> | null;
  if (trim && finiteNumber(trim.start) !== undefined && finiteNumber(trim.end) !== undefined) {
    job.trim = { start: trim.start as number, end: trim.end as number };
  }
  const crop = (raw.crop ?? null) as Record<string, unknown> | null;
  if (crop) {
    const values = ["x", "y", "width", "height"].map((key) => finiteNumber(crop[key]));
    if (values.every((v) => v !== undefined)) {
      job.crop = { x: values[0]!, y: values[1]!, width: values[2]!, height: values[3]! };
    }
  }
  job.masks = sanitizeMasks(raw.masks);
  const scale = (raw.scale ?? null) as Record<string, unknown> | null;
  if (scale && finiteNumber(scale.width)) job.scale = { width: scale.width as number };
  if (raw.quality === "high" || raw.quality === "medium" || raw.quality === "small") job.quality = raw.quality;
  job.removeAudio = raw.removeAudio === true;
  const speed = finiteNumber(raw.speed);
  if (speed !== undefined) job.speed = speed;
  const gifFps = finiteNumber(raw.gifFps);
  if (gifFps !== undefined) job.gifFps = gifFps;
  return job;
}

type ExportResult = { ok: true; outputPath: string } | { ok: false; canceled: true } | { ok: false; error: string };

export type SaveRecordingResult = { ok: true; path: string } | { ok: false; canceled: true } | { ok: false; error: string };

export interface RecordingState {
  active: boolean;
  defaultName?: string;
  saved?: boolean;
  savedPath?: string;
}

export interface OpenVideoOptions {
  /** Set when filePath is a fresh screen recording's temp file owned by the editor. */
  recording?: { defaultName: string };
}

/** A recording handed over by the recorder; the editor owns its temp file. */
interface RecordingSession {
  tempPath: string;
  key: string;
  defaultName: string;
  saved: boolean;
  savedPath?: string;
  exported: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const REMOVE_ATTEMPTS = 5;
const REMOVE_RETRY_MS = 200;

/**
 * Deletes a file, retrying a few times: on Windows the file may still be held
 * briefly (EBUSY / EPERM) after the <video> element released it. Never throws.
 */
export async function removeWithRetry(
  filePath: string,
  attempts = REMOVE_ATTEMPTS,
  delayMs = REMOVE_RETRY_MS,
): Promise<boolean> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rm(filePath, { force: true });
      return true;
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  diagLog("video-editor", `remove recording temp failed: ${errorText(lastError)} path=${filePath}`);
  return false;
}

/**
 * Owns the single "视频工具箱" window: file picking, probing, previews through
 * a restricted dockwisp-media: protocol and ffmpeg exports with progress.
 */
export class VideoEditorController {
  private window: BrowserWindow | null = null;
  private loaded = false;
  private pendingFile: string | null = null;
  /** Files the window may stream: probed, picked, dropped or opened by main. */
  private readonly allowed = new Set<string>();
  private readonly probed = new Map<string, MediaInfo>();
  private running: {
    task: RunningExport;
    outputPath: string;
    inputKey: string;
    canceled: boolean;
    done: Promise<unknown>;
  } | null = null;
  private protocolRegistered = false;
  private recording: RecordingSession | null = null;
  /** Set once the user has agreed to close (or nothing needed asking). */
  private closeConfirmed = false;
  private prompting = false;
  private quitting = false;

  constructor(private readonly settings: SettingsStore) {
    this.registerIpc();
    nativeTheme.on("updated", () => this.sendTheme());
  }

  open(filePath?: string, opts?: OpenVideoOptions): void {
    void this.openAsync(filePath, opts).catch((error: unknown) => {
      diagLog("video-editor", `open failed: ${errorText(error)}`);
    });
  }

  /**
   * Call from app "before-quit": an unhandled recording's temp file is kept
   * (and logged) so quitting never loses it; handled ones are removed.
   */
  preserveRecordingOnQuit(): void {
    this.quitting = true;
    const rec = this.recording;
    if (!rec) return;
    this.recording = null;
    if (this.isUnhandled(rec)) {
      diagLog("video-editor", `quit with unsaved recording kept at: ${rec.tempPath}`);
      return;
    }
    try {
      rmSync(rec.tempPath, { force: true });
    } catch (error) {
      diagLog("video-editor", `remove recording temp failed: ${errorText(error)} path=${rec.tempPath}`);
    }
  }

  private async openAsync(filePath?: string, opts?: OpenVideoOptions): Promise<void> {
    const file = filePath && existsSync(filePath) ? path.resolve(filePath) : null;
    const existing = this.window && !this.window.isDestroyed() ? this.window : null;
    const incoming = file && opts?.recording ? opts.recording : null;

    // Switching away from an unhandled recording: ask first.
    if (existing && file && this.recording && this.recording.key !== normalizeKey(file)) {
      const proceed = await this.confirmLeaveRecording(existing, incoming ? "new-recording" : "open-file");
      if (!proceed) {
        if (incoming) {
          // Keep the new recording's temp file rather than losing it.
          diagLog("video-editor", `new recording not opened, kept at: ${file}`);
          void dialog.showMessageBox(existing, {
            type: "info",
            title: "新录屏未打开",
            message: "新录屏未打开，临时文件已保留",
            detail: file,
            noLink: true,
          });
        }
        return;
      }
      await this.dropRecording();
    }

    if (file) this.allowed.add(normalizeKey(file));
    if (incoming && file) {
      this.recording = {
        tempPath: file,
        key: normalizeKey(file),
        defaultName: incoming.defaultName,
        saved: false,
        exported: false,
      };
      this.closeConfirmed = false;
    }
    const current = this.window && !this.window.isDestroyed() ? this.window : null;
    if (current && this.loaded && file) {
      this.sendRecordingState();
      current.webContents.send("video-editor:open-file", file);
    } else if (file) {
      this.pendingFile = file;
    }
    const window = current ?? this.createWindow();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  // ---------------------------------------------------------------- recording session

  private isUnhandled(rec: RecordingSession): boolean {
    return !rec.saved && !rec.exported;
  }

  private recordingState(): RecordingState {
    const rec = this.recording;
    if (!rec) return { active: false };
    return {
      active: true,
      defaultName: rec.defaultName,
      saved: rec.saved,
      ...(rec.savedPath ? { savedPath: rec.savedPath } : {}),
    };
  }

  private sendRecordingState(): void {
    if (this.window && !this.window.isDestroyed() && this.loaded) {
      this.window.webContents.send("video-editor:recording-state", this.recordingState());
    }
  }

  /**
   * Asks what to do with an unhandled recording before it goes away.
   * Resolves true when it is fine to continue (saved or discarded).
   */
  private async confirmLeaveRecording(
    window: BrowserWindow,
    reason: "close" | "open-file" | "new-recording",
  ): Promise<boolean> {
    const rec = this.recording;
    if (!rec || !this.isUnhandled(rec)) return true;
    if (this.prompting) return false;
    this.prompting = true;
    try {
      const detail =
        reason === "close"
          ? "关闭视频工具箱后，未保存的录屏将被删除。"
          : reason === "new-recording"
            ? "打开新的录屏前，请先处理当前录屏，未保存的录屏将被删除。"
            : "打开其他文件后，未保存的录屏将被删除。";
      const { response } = await dialog.showMessageBox(window, {
        type: "question",
        title: "录屏尚未保存",
        message: "当前录屏尚未保存",
        detail,
        buttons: ["保存录屏", "丢弃", "取消"],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (response === 0) {
        const result = await this.saveRecording();
        if (!result.ok && "error" in result) {
          await dialog.showMessageBox(window, {
            type: "error",
            title: "保存录屏失败",
            message: "保存录屏失败",
            detail: result.error,
            noLink: true,
          });
        }
        return result.ok;
      }
      return response === 1;
    } finally {
      this.prompting = false;
    }
  }

  private async saveRecording(): Promise<SaveRecordingResult> {
    const rec = this.recording;
    const window = this.window && !this.window.isDestroyed() ? this.window : null;
    if (!rec) return { ok: false, error: "没有可保存的录屏" };
    const ext = extOf(rec.tempPath) || extOf(rec.defaultName) || "webm";
    const name = ext === "mp4" ? "MP4 视频" : ext === "webm" ? "WebM 视频" : "视频";
    const options: Electron.SaveDialogOptions = {
      title: "保存录屏",
      defaultPath: rec.savedPath ?? path.join(app.getPath("videos"), rec.defaultName),
      filters: [{ name, extensions: [ext] }],
    };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    let target = result.filePath;
    if (!target.toLowerCase().endsWith(`.${ext}`)) target += `.${ext}`;
    if (normalizeKey(target) === rec.key) return { ok: false, error: "不能保存到临时文件本身" };
    try {
      // copy, not rename: the <video> element may still hold the temp file.
      await copyFile(rec.tempPath, target);
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
    if (this.recording === rec) {
      rec.saved = true;
      rec.savedPath = target;
      this.sendRecordingState();
    }
    return { ok: true, path: target };
  }

  /** Ends the session: stops exports reading it and deletes the temp file. */
  private async dropRecording(): Promise<void> {
    const rec = this.recording;
    if (!rec) return;
    this.recording = null;
    this.sendRecordingState();
    const running = this.running;
    if (running && running.inputKey === rec.key) {
      void this.cancelExport();
      await running.done.catch(() => undefined);
    }
    await this.removeTemp(rec);
  }

  private async removeTemp(rec: RecordingSession): Promise<void> {
    this.allowed.delete(rec.key);
    this.probed.delete(rec.key);
    await removeWithRetry(rec.tempPath);
  }

  private async discardRecording(): Promise<void> {
    // Stop any export first and wait for ffmpeg to exit, so it no longer reads the file.
    const running = this.running;
    if (running) {
      void this.cancelExport();
      await running.done.catch(() => undefined);
    }
    const rec = this.recording;
    this.recording = null;
    if (rec) await this.removeTemp(rec);
    const window = this.window;
    if (window && !window.isDestroyed()) {
      // Once the window (and its <video>) is gone, try again in case the first pass hit EBUSY.
      if (rec) window.once("closed", () => void removeWithRetry(rec.tempPath));
      this.closeConfirmed = true;
      window.close();
    }
  }

  /** Push the current theme to the window (call after the theme setting changes). */
  sendTheme(): void {
    if (this.window && !this.window.isDestroyed() && this.loaded) {
      this.window.webContents.send("video-editor:theme", this.resolveTheme());
    }
  }

  private resolveTheme(): "light" | "dark" {
    const preference = this.settings.get().theme;
    if (preference === "system") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
    return preference;
  }

  private ensureProtocol(): Electron.Session {
    const ses = session.fromPartition(PARTITION);
    if (this.protocolRegistered) return ses;
    this.protocolRegistered = true;
    ses.protocol.handle(MEDIA_SCHEME, (request) => this.serveMedia(request));
    return ses;
  }

  private serveMedia(request: Request): Response {
    let filePath: string;
    try {
      const url = new URL(request.url);
      filePath = decodeURIComponent(url.pathname.replace(/^\//, ""));
    } catch {
      return new Response("bad request", { status: 400 });
    }
    if (!filePath || !path.isAbsolute(filePath) || !MEDIA_EXTENSIONS.has(extOf(filePath))) {
      return new Response("forbidden", { status: 403 });
    }
    if (!this.allowed.has(normalizeKey(filePath))) return new Response("forbidden", { status: 403 });
    let size: number;
    try {
      const stat = statSync(filePath);
      if (!stat.isFile()) return new Response("not found", { status: 404 });
      size = stat.size;
    } catch {
      return new Response("not found", { status: 404 });
    }
    const type = MIME[extOf(filePath)] ?? "application/octet-stream";
    const range = parseRange(request.headers.get("range"), size);
    if (range === "invalid") {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const body =
      size === 0
        ? null
        : (Readable.toWeb(createReadStream(filePath, { start, end })) as unknown as ReadableStream<Uint8Array>);
    const headers: Record<string, string> = {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Content-Length": String(size === 0 ? 0 : end - start + 1),
      "Cache-Control": "no-store",
    };
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    return new Response(body, { status: range ? 206 : 200, headers });
  }

  private createWindow(): BrowserWindow {
    const theme = this.resolveTheme();
    const ses = this.ensureProtocol();
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(1280, Math.max(800, display.workArea.width - 80));
    const height = Math.min(820, Math.max(520, display.workArea.height - 80));
    const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
    const y = Math.round(display.workArea.y + (display.workArea.height - height) / 2);
    const window = new BrowserWindow({
      x,
      y,
      width,
      height,
      minWidth: 760,
      minHeight: 500,
      show: false,
      frame: true,
      autoHideMenuBar: true,
      hasShadow: true,
      backgroundColor: theme === "dark" ? "#1b1c23" : "#f3f4f8",
      title: "视频工具箱",
      webPreferences: {
        preload: path.join(__dirname, "..", "preload", "video-editor.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        session: ses,
      },
    });
    this.window = window;
    this.loaded = false;
    this.closeConfirmed = false;
    window.on("close", (event) => {
      if (this.quitting || this.closeConfirmed) return;
      const rec = this.recording;
      if (!rec || !this.isUnhandled(rec)) return;
      event.preventDefault();
      void this.confirmLeaveRecording(window, "close").then((proceed) => {
        if (!proceed || window.isDestroyed()) return;
        this.closeConfirmed = true;
        window.close();
      });
    });
    window.on("closed", () => {
      if (this.window === window) {
        this.window = null;
        this.loaded = false;
        this.pendingFile = null;
        this.closeConfirmed = false;
        const running = this.running;
        if (running) void this.cancelExport();
        const rec = this.recording;
        // On quit, preserveRecordingOnQuit() decides what happens to the temp file.
        if (rec && !this.quitting) {
          this.recording = null;
          void (async () => {
            if (running) await running.done.catch(() => undefined);
            await this.removeTemp(rec);
          })();
        }
      }
    });
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.once("did-finish-load", () => {
      if (window.isDestroyed()) return;
      this.loaded = true;
      window.webContents.send("video-editor:theme", this.resolveTheme());
    });
    void window.loadFile(path.join(__dirname, "..", "renderer", "video-editor", "index.html"));
    return window;
  }

  private fromWindow(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
    return this.window !== null && !this.window.isDestroyed() && event.sender === this.window.webContents;
  }

  private async ffmpegStatus(): Promise<FfmpegStatus> {
    return locateFfmpeg(this.settings.get().ffmpegPath ?? "");
  }

  private async requireFfmpeg(): Promise<string> {
    const status = await this.ffmpegStatus();
    if (!status.available || !status.path) throw new Error("未找到 ffmpeg，请先安装或在设置中指定 ffmpeg.exe");
    return status.path;
  }

  private async probe(filePath: string): Promise<MediaInfo> {
    const resolved = path.resolve(filePath);
    const stat = statSync(resolved);
    if (!stat.isFile()) throw new Error("不是文件");
    if (MEDIA_EXTENSIONS.has(extOf(resolved))) this.allowed.add(normalizeKey(resolved));
    const ffmpeg = await this.requireFfmpeg();
    const info = await probeMedia(ffmpeg, resolved);
    const media: MediaInfo = { path: resolved, name: path.basename(resolved), sizeBytes: stat.size, ...info };
    this.allowed.add(normalizeKey(resolved));
    this.probed.set(normalizeKey(resolved), media);
    return media;
  }

  private async exportVideo(job: VideoExportJob): Promise<ExportResult> {
    if (this.running) return { ok: false, error: "已有导出任务正在进行" };
    const window = this.window;
    if (!window || window.isDestroyed()) return { ok: false, canceled: true };
    let ffmpeg: string;
    let info: MediaInfo;
    try {
      ffmpeg = await this.requireFfmpeg();
      const input = path.resolve(job.input);
      info = this.probed.get(normalizeKey(input)) ?? (await this.probe(input));
      job = { ...job, input };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    const parsed = path.parse(job.input);
    const ext = job.format;
    const names: Record<string, string> = { mp4: "MP4 视频", gif: "GIF 动图", mp3: "MP3 音频" };
    const rec = this.recording && this.recording.key === normalizeKey(job.input) ? this.recording : null;
    const defaultPath = rec
      ? path.join(app.getPath("videos"), `${path.parse(rec.defaultName).name}-edited.${ext}`)
      : path.join(parsed.dir, `${parsed.name}-edited.${ext}`);
    const result = await dialog.showSaveDialog(window, {
      title: "导出",
      defaultPath,
      filters: [{ name: names[ext], extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    let outputPath = result.filePath;
    if (!outputPath.toLowerCase().endsWith(`.${ext}`)) outputPath += `.${ext}`;
    if (normalizeKey(outputPath) === normalizeKey(job.input)) {
      return { ok: false, error: "输出文件不能覆盖原文件" };
    }
    let plan;
    try {
      plan = buildExportArgs(job, info, outputPath);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    const total = plan.outputDurationSec;
    let task: RunningExport;
    try {
      task = runExport(ffmpeg, plan.args, (timeSec) => {
        if (window.isDestroyed()) return;
        window.webContents.send("video-editor:progress", { percent: progressPercent(timeSec, total), timeSec });
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    const running = { task, outputPath, inputKey: normalizeKey(job.input), canceled: false, done: task.promise };
    this.running = running;
    const { code, stderrTail } = await task.promise;
    this.running = null;
    if (running.canceled) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      return { ok: false, canceled: true };
    }
    if (code !== 0) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      const lines = stderrTail.trim().split(/\r?\n/).filter(Boolean);
      return { ok: false, error: `ffmpeg 导出失败（退出码 ${code}）${lines.length ? `：${lines.slice(-3).join(" ")}` : ""}` };
    }
    if (!window.isDestroyed()) window.webContents.send("video-editor:progress", { percent: 100, timeSec: total });
    if (rec && this.recording === rec) {
      rec.exported = true;
      this.sendRecordingState();
    }
    return { ok: true, outputPath };
  }

  private async cancelExport(): Promise<void> {
    const running = this.running;
    if (!running) return;
    running.canceled = true;
    running.task.cancel();
    // exportVideo deletes the partial output once the process has exited.
  }

  private registerIpc(): void {
    ipcMain.handle("video-editor:get-initial-file", (event) => {
      if (!this.fromWindow(event)) return null;
      const file = this.pendingFile;
      this.pendingFile = null;
      return file;
    });

    ipcMain.handle("video-editor:get-theme", (event) => {
      if (!this.fromWindow(event)) return "light";
      return this.resolveTheme();
    });

    ipcMain.handle("video-editor:pick-file", async (event) => {
      if (!this.fromWindow(event) || !this.window) return null;
      const result = await dialog.showOpenDialog(this.window, {
        title: "选择视频",
        properties: ["openFile"],
        filters: [
          { name: "视频", extensions: VIDEO_EXTENSIONS },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const file = path.resolve(result.filePaths[0]);
      if (this.recording && this.recording.key !== normalizeKey(file) && this.window) {
        const proceed = await this.confirmLeaveRecording(this.window, "open-file");
        if (!proceed) return null;
        await this.dropRecording();
      }
      this.allowed.add(normalizeKey(file));
      return file;
    });

    ipcMain.handle("video-editor:get-recording-state", (event) => {
      if (!this.fromWindow(event)) return { active: false };
      return this.recordingState();
    });

    ipcMain.handle("video-editor:save-recording", async (event): Promise<SaveRecordingResult> => {
      if (!this.fromWindow(event)) return { ok: false, error: "forbidden" };
      return this.saveRecording();
    });

    ipcMain.handle("video-editor:discard-recording", async (event): Promise<void> => {
      if (!this.fromWindow(event)) return;
      await this.discardRecording();
    });

    ipcMain.handle("video-editor:probe", async (event, filePath: unknown) => {
      if (!this.fromWindow(event)) throw new Error("forbidden");
      if (typeof filePath !== "string" || !filePath) throw new Error("文件路径无效");
      return this.probe(filePath);
    });

    ipcMain.handle("video-editor:ffmpeg-status", async (event) => {
      if (!this.fromWindow(event)) return { available: false };
      return this.ffmpegStatus();
    });

    ipcMain.handle("video-editor:choose-ffmpeg", async (event) => {
      if (!this.fromWindow(event) || !this.window) return { available: false };
      const result = await dialog.showOpenDialog(this.window, {
        title: "选择 ffmpeg.exe",
        properties: ["openFile"],
        filters: [{ name: "ffmpeg", extensions: ["exe"] }],
      });
      if (result.canceled || !result.filePaths[0]) return this.ffmpegStatus();
      const chosen = result.filePaths[0];
      const version = await verifyFfmpeg(chosen);
      if (!version) {
        await dialog.showMessageBox(this.window, {
          type: "warning",
          title: "无法使用",
          message: "所选文件不是可用的 ffmpeg",
          detail: chosen,
        });
        return this.ffmpegStatus();
      }
      this.settings.update({ ffmpegPath: chosen });
      return { available: true, path: chosen, source: "settings", version } satisfies FfmpegStatus;
    });

    ipcMain.on("video-editor:open-ffmpeg-download", (event) => {
      if (!this.fromWindow(event)) return;
      void shell.openExternal(FFMPEG_DOWNLOAD_URL);
    });

    ipcMain.handle("video-editor:export", async (event, payload: unknown) => {
      if (!this.fromWindow(event)) return { ok: false, error: "forbidden" };
      const job = sanitizeJob(payload);
      if (!job) return { ok: false, error: "导出参数无效" };
      return this.exportVideo(job);
    });

    ipcMain.on("video-editor:cancel-export", (event) => {
      if (!this.fromWindow(event)) return;
      void this.cancelExport();
    });

    ipcMain.on("video-editor:show-in-folder", (event, filePath: unknown) => {
      if (!this.fromWindow(event) || typeof filePath !== "string" || !existsSync(filePath)) return;
      shell.showItemInFolder(filePath);
    });

    ipcMain.on("video-editor:open-path", (event, filePath: unknown) => {
      if (!this.fromWindow(event) || typeof filePath !== "string" || !existsSync(filePath)) return;
      // Only media files: openPath on an arbitrary path could launch executables.
      if (!MEDIA_EXTENSIONS.has(extOf(filePath)) && extOf(filePath) !== "gif") return;
      void shell.openPath(filePath);
    });

    ipcMain.on("video-editor:close", (event) => {
      if (!this.fromWindow(event)) return;
      this.window?.close();
    });
  }
}
