/**
 * ffmpeg helpers for the built-in 视频工具箱: locate an ffmpeg.exe, probe a
 * media file from `ffmpeg -i` stderr (no ffprobe needed), build export
 * argument lists and run an export while parsing `-progress pipe:1`.
 *
 * Argument building and output parsing are pure functions so they can be unit
 * tested without ffmpeg. This module never imports electron.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

// ------------------------------------------------------------------ types

export type FfmpegSource = "settings" | "path" | "common";

export interface FfmpegStatus {
  available: boolean;
  path?: string;
  source?: FfmpegSource;
  version?: string;
}

export interface MediaInfo {
  path: string;
  name: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string;
}

export interface VideoRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoMask extends VideoRect {
  mode: "mosaic" | "blur";
  /** 1-10. */
  strength?: number;
  /** Seconds in the original video's timeline. */
  start?: number;
  end?: number;
}

export type ExportQuality = "high" | "medium" | "small";
export type ExportFormat = "mp4" | "gif" | "mp3";

export interface VideoExportJob {
  input: string;
  trim?: { start: number; end: number };
  crop?: VideoRect;
  masks?: VideoMask[];
  scale?: { width: number } | null;
  quality?: ExportQuality;
  format: ExportFormat;
  removeAudio?: boolean;
  /** 0.25-4. */
  speed?: number;
  gifFps?: number;
}

/** The subset of MediaInfo the argument builder needs. */
export interface ExportSourceInfo {
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface ExportPlan {
  args: string[];
  /** Duration of the produced file in seconds (0 when unknown). */
  outputDurationSec: number;
}

// ------------------------------------------------------------------ pure helpers

const CRF: Record<ExportQuality, number> = { high: 18, medium: 23, small: 28 };

function num(value: number): string {
  return String(Number(value.toFixed(6)));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function even(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

/** Split a playback speed into atempo factors, each within 0.5-2. */
export function atempoChain(speed: number): number[] {
  if (!Number.isFinite(speed) || speed <= 0 || Math.abs(speed - 1) < 1e-9) return [];
  const factors: number[] = [];
  let rest = speed;
  while (rest > 2 + 1e-9) {
    factors.push(2);
    rest /= 2;
  }
  while (rest < 0.5 - 1e-9) {
    factors.push(0.5);
    rest /= 0.5;
  }
  if (Math.abs(rest - 1) > 1e-9) factors.push(Number(rest.toFixed(6)));
  return factors;
}

/** Clamp a rect to the frame; returns null when it collapses below 2x2. */
function fitRect(rect: VideoRect, frameWidth: number, frameHeight: number): VideoRect | null {
  let x = Math.round(rect.x);
  let y = Math.round(rect.y);
  let width = Math.round(rect.width);
  let height = Math.round(rect.height);
  if (frameWidth > 0 && frameHeight > 0) {
    x = clamp(x, 0, frameWidth - 2);
    y = clamp(y, 0, frameHeight - 2);
    width = Math.min(width, frameWidth - x);
    height = Math.min(height, frameHeight - y);
  } else {
    x = Math.max(0, x);
    y = Math.max(0, y);
  }
  if (width < 2 || height < 2) return null;
  return { x, y, width, height };
}

function maskEffect(mask: VideoMask, width: number, height: number): string {
  const strength = clamp(Math.round(mask.strength ?? 5), 1, 10);
  if (mask.mode === "blur") {
    // boxblur's chroma radius must fit the (half-size) chroma plane.
    const limit = Math.max(1, Math.floor(Math.min(width, height) / 4));
    const radius = clamp(strength * 2, 1, limit);
    return `boxblur=${radius}:2`;
  }
  const block = 4 + strength * 3;
  const smallW = Math.max(1, Math.round(width / block));
  const smallH = Math.max(1, Math.round(height / block));
  return `scale=${smallW}:${smallH}:flags=area,scale=${width}:${height}:flags=neighbor`;
}

/**
 * Build the ffmpeg argument list for an export. Throws with a user-facing
 * message when the job cannot be satisfied (for example mp3 without audio).
 */
export function buildExportArgs(
  job: VideoExportJob,
  info: ExportSourceInfo,
  outputPath: string,
): ExportPlan {
  const speed = clamp(Number.isFinite(job.speed) ? Number(job.speed) : 1, 0.25, 4);
  const args = ["-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats"];

  let trimStart = 0;
  let sourceDuration = info.durationSec > 0 ? info.durationSec : 0;
  if (job.trim) {
    const start = Math.max(0, job.trim.start);
    const end = job.trim.end;
    if (!(end > start)) throw new Error("剪切范围无效：结束时间必须晚于开始时间");
    trimStart = start;
    sourceDuration = end - start;
    if (start > 0) args.push("-ss", num(start));
    args.push("-to", num(end));
  }
  args.push("-i", job.input);
  const outputDurationSec = sourceDuration > 0 ? sourceDuration / speed : 0;
  const tempo = atempoChain(speed);

  if (job.format === "mp3") {
    if (!info.hasAudio) throw new Error("该视频没有音轨，无法导出 MP3");
    args.push("-vn", "-map", "0:a:0");
    if (tempo.length > 0) args.push("-af", tempo.map((f) => `atempo=${num(f)}`).join(","));
    args.push("-c:a", "libmp3lame", "-q:a", "2", outputPath);
    return { args, outputDurationSec };
  }

  const graph: string[] = [];
  let label = "0:v";
  const trimEnd = job.trim ? job.trim.end : Number.POSITIVE_INFINITY;
  let index = 0;
  for (const mask of job.masks ?? []) {
    const rect = fitRect(mask, info.width, info.height);
    if (!rect) continue;
    const hasStart = typeof mask.start === "number" && Number.isFinite(mask.start);
    const hasEnd = typeof mask.end === "number" && Number.isFinite(mask.end);
    const maskStart = hasStart ? Number(mask.start) : 0;
    const maskEnd = hasEnd ? Number(mask.end) : Number.POSITIVE_INFINITY;
    if (maskEnd <= trimStart || maskStart >= trimEnd || maskEnd <= maskStart) continue;
    let enable = "";
    if (hasStart || hasEnd) {
      const s = Math.max(0, maskStart - trimStart);
      const e = hasEnd ? maskEnd - trimStart : 1e9;
      enable = `:enable='between(t,${num(s)},${num(e)})'`;
    }
    const { x, y, width, height } = rect;
    graph.push(`[${label}]split[mb${index}][ms${index}]`);
    graph.push(`[ms${index}]crop=${width}:${height}:${x}:${y},${maskEffect(mask, width, height)}[mf${index}]`);
    graph.push(`[mb${index}][mf${index}]overlay=${x}:${y}${enable}[mv${index}]`);
    label = `mv${index}`;
    index += 1;
  }

  const chain: string[] = [];
  const scaleWidth = job.scale && job.scale.width > 0 ? even(Math.round(job.scale.width)) : 0;
  const isMp4 = job.format === "mp4";
  let cropped = false;
  if (job.crop) {
    const rect = fitRect(job.crop, info.width, info.height);
    if (rect) {
      // libx264 + yuv420p needs even dimensions unless a scale follows.
      const width = isMp4 && !scaleWidth ? even(rect.width) : rect.width;
      const height = isMp4 && !scaleWidth ? even(rect.height) : rect.height;
      chain.push(`crop=${width}:${height}:${rect.x}:${rect.y}`);
      cropped = true;
    }
  }
  if (scaleWidth) {
    chain.push(`scale=${scaleWidth}:-2`);
  } else if (isMp4 && !cropped && (info.width % 2 !== 0 || info.height % 2 !== 0)) {
    chain.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
  }
  if (Math.abs(speed - 1) > 1e-9) chain.push(`setpts=PTS/${num(speed)}`);

  if (job.format === "gif") {
    const fps = clamp(Math.round(job.gifFps ?? 12), 1, 50);
    chain.push(`fps=${fps}`);
    graph.push(`[${label}]${chain.join(",")},split[g0][g1]`);
    graph.push("[g0]palettegen[pal]");
    graph.push("[g1][pal]paletteuse[vout]");
    args.push("-filter_complex", graph.join(";"), "-map", "[vout]", "-an", "-loop", "0", outputPath);
    return { args, outputDurationSec };
  }

  graph.push(`[${label}]${chain.length > 0 ? chain.join(",") : "null"}[vout]`);
  const keepAudio = info.hasAudio && !job.removeAudio;
  if (keepAudio && tempo.length > 0) {
    graph.push(`[0:a:0]${tempo.map((f) => `atempo=${num(f)}`).join(",")}[aout]`);
  }
  args.push("-filter_complex", graph.join(";"), "-map", "[vout]");
  if (keepAudio) args.push("-map", tempo.length > 0 ? "[aout]" : "0:a:0");
  const crf = CRF[job.quality ?? "medium"] ?? CRF.medium;
  args.push("-c:v", "libx264", "-preset", "fast", "-crf", String(crf), "-pix_fmt", "yuv420p");
  if (keepAudio) args.push("-c:a", "aac", "-b:a", "160k");
  else args.push("-an");
  args.push("-movflags", "+faststart", outputPath);
  return { args, outputDurationSec };
}

function parseClock(h: string, m: string, s: string): number {
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

/** Parse the stream summary that `ffmpeg -i <file>` prints to stderr. */
export function parseProbeOutput(stderr: string): Omit<MediaInfo, "path" | "name" | "sizeBytes"> {
  const duration = stderr.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
  const video = stderr.match(/Stream #\d+:\d+[^\n]*?: Video: ([^\s,]+)([^\n]*)/);
  const audio = stderr.match(/Stream #\d+:\d+[^\n]*?: Audio: ([^\s,]+)/);
  let width = 0;
  let height = 0;
  let fps = 0;
  if (video) {
    const size = video[2].match(/[\s,](\d{2,5})x(\d{2,5})(?=[\s,\]]|$)/);
    if (size) {
      width = Number(size[1]);
      height = Number(size[2]);
    }
    const fpsMatch = video[2].match(/(\d+(?:\.\d+)?)\s*fps/);
    const tbr = video[2].match(/(\d+(?:\.\d+)?)(k?)\s*tbr/);
    if (fpsMatch) fps = Number(fpsMatch[1]);
    else if (tbr && !tbr[2]) fps = Number(tbr[1]);
  }
  return {
    durationSec: duration ? parseClock(duration[1], duration[2], duration[3]) : 0,
    width,
    height,
    fps,
    hasAudio: Boolean(audio),
    videoCodec: video ? video[1] : "",
    audioCodec: audio ? audio[1] : "",
  };
}

/** Last `time=HH:MM:SS.xx` in ffmpeg's stats output, in seconds (0 if none). */
export function parseLastStatsTime(stderr: string): number {
  let last = 0;
  for (const match of stderr.matchAll(/time=\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)) {
    last = parseClock(match[1], match[2], match[3]);
  }
  return last;
}

/**
 * Read the processed time from one `-progress` key=value line. `out_time_ms`
 * is (despite its name) microseconds, same as `out_time_us`. Returns null for
 * other keys or N/A values.
 */
export function parseProgressLine(line: string): number | null {
  const match = line.trim().match(/^(out_time_us|out_time_ms|out_time)=(.+)$/);
  if (!match) return null;
  const value = match[2].trim();
  if (match[1] === "out_time") {
    const clock = value.match(/^(-?\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
    return clock ? Math.max(0, parseClock(clock[1], clock[2], clock[3])) : null;
  }
  const micros = Number(value);
  return Number.isFinite(micros) ? Math.max(0, micros / 1e6) : null;
}

export function progressPercent(timeSec: number, totalSec: number): number {
  if (!(totalSec > 0)) return 0;
  return clamp((timeSec / totalSec) * 100, 0, 100);
}

/** First line of `ffmpeg -version`, e.g. "7.1-full_build-www.gyan.dev". */
export function parseVersion(stdout: string): string | null {
  const match = stdout.match(/ffmpeg version (\S+)/);
  return match ? match[1] : null;
}

// ------------------------------------------------------------------ process helpers

interface CaptureResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const MAX_CAPTURE = 4 * 1024 * 1024;

function runCapture(exe: string, args: string[], timeoutMs: number): Promise<CaptureResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: String(error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < MAX_CAPTURE) stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > MAX_CAPTURE) stderr = stderr.slice(-MAX_CAPTURE / 2);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr || String(error) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** Run `<exe> -version`; returns the version string when it is a working ffmpeg. */
export async function verifyFfmpeg(exe: string): Promise<string | null> {
  if (!exe || !existsSync(exe)) return null;
  const result = await runCapture(exe, ["-hide_banner", "-version"], 10_000);
  if (result.code !== 0) return null;
  return parseVersion(result.stdout) ?? (result.stdout.includes("ffmpeg") ? "unknown" : null);
}

function commonLocations(): string[] {
  const env = process.env;
  const list = [path.join("C:\\", "ffmpeg", "bin", "ffmpeg.exe")];
  if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, "ffmpeg", "bin", "ffmpeg.exe"));
  if (env["ProgramFiles(x86)"]) list.push(path.join(env["ProgramFiles(x86)"], "ffmpeg", "bin", "ffmpeg.exe"));
  if (env.SCOOP) list.push(path.join(env.SCOOP, "shims", "ffmpeg.exe"));
  if (env.USERPROFILE) list.push(path.join(env.USERPROFILE, "scoop", "shims", "ffmpeg.exe"));
  if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "ffmpeg.exe"));
  list.push(path.join(env.ChocolateyInstall || path.join(env.ProgramData || "C:\\ProgramData", "chocolatey"), "bin", "ffmpeg.exe"));
  return list;
}

async function pathCandidates(): Promise<string[]> {
  const result = await runCapture("where.exe", ["ffmpeg"], 5_000);
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && /\.exe$/i.test(line));
}

/** Locate a working ffmpeg: settings → PATH → common install locations. */
export async function locateFfmpeg(settingsPath: string): Promise<FfmpegStatus> {
  const configured = settingsPath.trim();
  if (configured) {
    const version = await verifyFfmpeg(configured);
    if (version) return { available: true, path: configured, source: "settings", version };
  }
  for (const candidate of await pathCandidates()) {
    const version = await verifyFfmpeg(candidate);
    if (version) return { available: true, path: candidate, source: "path", version };
  }
  for (const candidate of commonLocations()) {
    const version = await verifyFfmpeg(candidate);
    if (version) return { available: true, path: candidate, source: "common", version };
  }
  return { available: false };
}

/** Probe a media file with `ffmpeg -i`; falls back to decoding for the duration. */
export async function probeMedia(
  ffmpeg: string,
  filePath: string,
): Promise<Omit<MediaInfo, "path" | "name" | "sizeBytes">> {
  const result = await runCapture(ffmpeg, ["-hide_banner", "-i", filePath], 20_000);
  const info = parseProbeOutput(result.stderr);
  if (!info.videoCodec && !info.audioCodec) {
    const reason = result.stderr.trim().split(/\r?\n/).pop() ?? "";
    throw new Error(`无法识别该文件${reason ? `：${reason}` : ""}`);
  }
  if (!(info.durationSec > 0)) {
    // MediaRecorder webm often lacks a duration header: remux to null and read
    // the final timestamp. Stream copy keeps this fast.
    const scan = await runCapture(
      ffmpeg,
      ["-hide_banner", "-nostdin", "-i", filePath, "-map", "0", "-c", "copy", "-f", "null", "-"],
      120_000,
    );
    info.durationSec = parseLastStatsTime(scan.stderr);
  }
  return info;
}

export interface RunningExport {
  promise: Promise<{ code: number | null; stderrTail: string }>;
  cancel(): void;
}

/** Spawn an export; progress callbacks receive the processed output time. */
export function runExport(
  ffmpeg: string,
  args: string[],
  onTime: (timeSec: number) => void,
): RunningExport {
  const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stderrTail = "";
  let buffer = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const time = parseProgressLine(line);
      if (time !== null) onTime(time);
    }
  });
  child.stderr?.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-8_000);
  });
  const promise = new Promise<{ code: number | null; stderrTail: string }>((resolve) => {
    child.on("error", (error) => resolve({ code: -1, stderrTail: stderrTail || String(error) }));
    child.on("close", (code) => resolve({ code, stderrTail }));
  });
  return {
    promise,
    cancel: () => {
      if (child.exitCode === null && !child.killed) child.kill();
    },
  };
}
