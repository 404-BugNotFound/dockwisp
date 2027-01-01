/**
 * Icon extraction for the background icon worker. Pure Node (no Electron
 * APIs): file reads, ICO/PE decoding and PNG encoding all run off the main
 * thread, returning small data URLs for the launcher renderer.
 */

import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { iconCacheKey } from "../core/icon-cache";
import {
  decodeIconImage,
  pickIconImage,
  readIcoEntries,
  readPeIconGroup,
  type DecodedIcon,
  type IconImageEntry,
} from "../core/pe-icon";

/** Rendered size: the launcher shows 40px icons, so 64px stays sharp at 150%. */
export const ICON_RENDER_SIZE = 64;
const MAX_ICO_FILE_BYTES = 8 * 1024 * 1024;
const PE_EXTENSIONS = new Set([".exe", ".dll"]);
/** Files that already are the icon; the shell would return their file-type handler's icon instead. */
export const IMAGE_ICON_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".bmp", ".gif", ".ico"]);

/** Shortcut fields needed to resolve its icon; read on the main process. */
export interface IconShortcutDetails {
  icon?: string;
  iconIndex?: number;
  target?: string;
}

export type IconCandidateKind = "pe" | "ico" | "image";

export interface IconCandidate {
  kind: IconCandidateKind;
  source: string;
  iconIndex: number;
  /** Stat-based cache key; invalidated when the source file changes. */
  cacheKey: string;
}

export interface IconExtractionPlan {
  /** Extraction attempts in priority order (first success wins). */
  candidates: IconCandidate[];
  /** Source handed to Electron's `app.getFileIcon` when no candidate works. */
  fallbackSource: string;
  /** Cache key for storing the shell fallback result, when source stat succeeds. */
  fallbackKey?: string;
}

interface FileStat {
  mtimeMs: number;
  size: number;
}

function isPePath(filePath: string): boolean {
  return PE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isImageIconPath(filePath: string): boolean {
  return IMAGE_ICON_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isIcoPath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === ".ico";
}

async function fileStat(filePath: string): Promise<FileStat | null> {
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) return null;
    return { mtimeMs: stats.mtimeMs, size: stats.size };
  } catch {
    return null;
  }
}

/** Read the image entries of one icon group from a PE file. */
function readPeIconEntries(filePath: string, iconIndex: number): IconImageEntry[] {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return [];
  }
  try {
    return readPeIconGroup((offset, length) => {
      const buffer = Buffer.alloc(length);
      const bytesRead = readSync(fd, buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    }, iconIndex);
  } catch {
    return [];
  } finally {
    closeSync(fd);
  }
}

/** Read a standalone icon file (any extension) when it carries an ICO header. */
function readIcoFileEntries(filePath: string): IconImageEntry[] {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile() || stats.size > MAX_ICO_FILE_BYTES) return [];
    return readIcoEntries(readFileSync(filePath));
  } catch {
    return [];
  }
}

function decodeEntries(entries: IconImageEntry[]): DecodedIcon | null {
  const entry = pickIconImage(entries, ICON_RENDER_SIZE);
  return entry ? decodeIconImage(entry.data) : null;
}

/**
 * Decide which files to try for `filePath`, mirroring the previous in-process
 * extraction order: a shortcut's explicit icon file first, then its embedded
 * resource (or the target's), then the shortcut target's embedded icon. When
 * none works the caller falls back to the shell icon for `fallbackSource`.
 */
export async function planIconExtraction(
  filePath: string,
  shortcut?: IconShortcutDetails,
): Promise<IconExtractionPlan | null> {
  if (!filePath) return null;
  const fileInfo = await fileStat(filePath);
  if (!fileInfo) return null;

  const candidates: IconCandidate[] = [];
  const seen = new Set<string>();
  const addCandidate = async (
    kind: IconCandidateKind,
    source: string,
    iconIndex: number,
  ): Promise<FileStat | null> => {
    const dedupeKey = `${source.toLowerCase()}|${iconIndex}`;
    const info = await fileStat(source);
    if (!info) return null;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      candidates.push({
        kind,
        source,
        iconIndex,
        cacheKey: iconCacheKey({ kind, source, mtimeMs: info.mtimeMs, size: info.size, iconIndex }),
      });
    }
    return info;
  };

  const fallbackFor = async (source: string): Promise<IconExtractionPlan> => {
    const info = source === filePath ? fileInfo : await fileStat(source);
    const fallbackKey = info
      ? iconCacheKey({
          kind: "shell",
          source,
          mtimeMs: info.mtimeMs,
          size: info.size,
          iconIndex: 0,
        })
      : undefined;
    return { candidates, fallbackSource: source, fallbackKey };
  };

  if (isImageIconPath(filePath)) {
    await addCandidate(isIcoPath(filePath) ? "ico" : "image", filePath, 0);
    return fallbackFor(filePath);
  }

  let iconSource = filePath;
  let iconIndex = 0;
  let iconTarget: string | undefined;
  if (path.extname(filePath).toLowerCase() === ".lnk" && shortcut) {
    const targetInfo = shortcut.target ? await fileStat(shortcut.target) : null;
    if (shortcut.target && targetInfo) iconTarget = shortcut.target;
    const iconInfo = shortcut.icon ? await fileStat(shortcut.icon) : null;
    if (shortcut.icon && iconInfo && isImageIconPath(shortcut.icon)) {
      // app.getFileIcon on an .ico/.png returns the blank file-type page (seen
      // with Feishu's icon.ico); render such icon files directly instead.
      await addCandidate(isIcoPath(shortcut.icon) ? "ico" : "image", shortcut.icon, 0);
    }
    if (shortcut.icon && iconInfo) {
      iconSource = shortcut.icon;
      iconIndex = shortcut.iconIndex ?? 0;
    } else if (shortcut.target && targetInfo) {
      iconSource = shortcut.target;
      iconIndex = 0;
    }
  }

  // The shell returns the generic program icon for many executables (large
  // Electron apps among them); read the embedded icon resource first.
  if (isPePath(iconSource)) await addCandidate("pe", iconSource, iconIndex);
  else await addCandidate("ico", iconSource, 0);

  // A shortcut icon file the shell cannot render (an unreadable or non-icon
  // file) falls back to the shortcut target's embedded icon.
  if (iconSource !== filePath && iconTarget && isPePath(iconTarget)) {
    await addCandidate("pe", iconTarget, 0);
  }

  return fallbackFor(iconSource);
}

function bgraToRgba(bgra: Buffer, pixelCount: number): Buffer {
  const rgba = Buffer.allocUnsafe(pixelCount * 4);
  bgra.copy(rgba);
  for (let index = 0; index < pixelCount * 4; index += 4) {
    const blue = rgba[index];
    rgba[index] = rgba[index + 2];
    rgba[index + 2] = blue;
  }
  return rgba;
}

function resizeAndEncode(input: sharp.Sharp): Promise<Buffer> {
  return input
    .resize(ICON_RENDER_SIZE, ICON_RENDER_SIZE, {
      fit: "inside",
      withoutEnlargement: true,
      kernel: "lanczos3",
    })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** Encode a decoded RT_ICON image as a PNG data URL no larger than 64px. */
export async function encodeDecodedIcon(decoded: DecodedIcon): Promise<string | undefined> {
  try {
    const pipeline =
      decoded.kind === "png"
        ? sharp(decoded.data)
        : sharp(bgraToRgba(decoded.bgra, decoded.width * decoded.height), {
            raw: { width: decoded.width, height: decoded.height, channels: 4 },
          });
    const png = await resizeAndEncode(pipeline);
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return undefined;
  }
}

/** Render one candidate to a PNG data URL, or undefined when it has no icon. */
export async function renderIconCandidate(candidate: IconCandidate): Promise<string | undefined> {
  try {
    if (candidate.kind === "image") {
      const png = await resizeAndEncode(sharp(candidate.source));
      return `data:image/png;base64,${png.toString("base64")}`;
    }
    const entries =
      candidate.kind === "pe"
        ? readPeIconEntries(candidate.source, candidate.iconIndex)
        : readIcoFileEntries(candidate.source);
    if (entries.length === 0) return undefined;
    const decoded = decodeEntries(entries);
    if (!decoded) return undefined;
    return await encodeDecodedIcon(decoded);
  } catch {
    return undefined;
  }
}
