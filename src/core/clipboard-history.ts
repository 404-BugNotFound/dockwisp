/**
 * Clipboard history model. Pure logic (no electron): entry shapes, de-duplication,
 * retention limits, expiry, exclusion rules and search. The main-process monitor
 * (src/main/clipboard-history.ts) feeds it and persists the result.
 */

export type ClipboardEntryKind = "text" | "files" | "image";

export interface ClipboardEntry {
  id: string;
  kind: ClipboardEntryKind;
  /** Text content (text entries). */
  text?: string;
  /** Absolute paths (files entries). */
  files?: string[];
  /** Image size in pixels (image entries). */
  width?: number;
  height?: number;
  /** Small PNG data URL used as the row icon (image entries). */
  thumbnail?: string;
  /** Content fingerprint used for de-duplication. */
  hash: string;
  /** First and latest copy times (epoch ms). */
  createdAt: number;
  copiedAt: number;
}

export const CLIPBOARD_TEXT_LIMIT = 500;
export const CLIPBOARD_IMAGE_LIMIT = 50;
export const CLIPBOARD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Larger texts are not recorded: they bloat the encrypted index. */
export const CLIPBOARD_MAX_TEXT_LENGTH = 64 * 1024;

/**
 * Insert (or move to the top) an entry, then apply expiry and the per-kind
 * limits. Text and file entries share the 500 budget; images have their own 50.
 * Returns the new list (newest first) and the entries that were dropped, so the
 * caller can delete their image files.
 */
export function addClipboardEntry(
  entries: ClipboardEntry[],
  entry: ClipboardEntry,
  now = Date.now(),
): { entries: ClipboardEntry[]; removed: ClipboardEntry[] } {
  const removed: ClipboardEntry[] = [];
  const existing = entries.find((item) => item.kind === entry.kind && item.hash === entry.hash);
  const merged: ClipboardEntry = existing
    ? { ...existing, ...entry, id: existing.id, createdAt: existing.createdAt, copiedAt: entry.copiedAt }
    : entry;
  const rest = entries.filter((item) => item !== existing);
  const pruned = pruneClipboardEntries([merged, ...rest], now);
  removed.push(...pruned.removed);
  return { entries: pruned.entries, removed };
}

/** Drop expired entries and enforce the per-kind limits (list stays newest first). */
export function pruneClipboardEntries(
  entries: ClipboardEntry[],
  now = Date.now(),
): { entries: ClipboardEntry[]; removed: ClipboardEntry[] } {
  const sorted = entries.slice().sort((left, right) => right.copiedAt - left.copiedAt);
  const kept: ClipboardEntry[] = [];
  const removed: ClipboardEntry[] = [];
  let textCount = 0;
  let imageCount = 0;
  for (const entry of sorted) {
    if (now - entry.copiedAt > CLIPBOARD_MAX_AGE_MS) {
      removed.push(entry);
      continue;
    }
    if (entry.kind === "image") {
      if (imageCount >= CLIPBOARD_IMAGE_LIMIT) {
        removed.push(entry);
        continue;
      }
      imageCount += 1;
    } else {
      if (textCount >= CLIPBOARD_TEXT_LIMIT) {
        removed.push(entry);
        continue;
      }
      textCount += 1;
    }
    kept.push(entry);
  }
  return { entries: kept, removed };
}

export interface ClipboardPrivacyFlags {
  /** "ExcludeClipboardContentFromMonitorProcessing" is on the clipboard. */
  excludeFromMonitor?: boolean;
  /** "Clipboard Viewer Ignore" is on the clipboard. */
  viewerIgnore?: boolean;
  /** "CanIncludeInClipboardHistory" DWORD; -1 / undefined when absent. */
  canIncludeInHistory?: number;
  /** "CanUploadToCloudClipboard" DWORD; -1 / undefined when absent. */
  canUploadToCloud?: number;
}

/**
 * Whether the current clipboard content asked not to be recorded. Password
 * managers set these formats (the Windows clipboard history honours the same).
 */
export function shouldSkipClipboard(flags: ClipboardPrivacyFlags): boolean {
  if (flags.excludeFromMonitor || flags.viewerIgnore) return true;
  return flags.canIncludeInHistory === 0 || flags.canUploadToCloud === 0;
}

/** Stable, cheap fingerprint (FNV-1a 32-bit over UTF-16 code units, hex). */
export function fingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, "0")}${value.length.toString(16)}`;
}

/** One-line preview for a row title. */
export function clipboardPreview(entry: ClipboardEntry, max = 80): string {
  if (entry.kind === "image") return `图片 ${entry.width ?? 0}×${entry.height ?? 0}`;
  if (entry.kind === "files") {
    const files = entry.files ?? [];
    const names = files.map((file) => file.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || file);
    const head = names.slice(0, 3).join("、");
    return files.length > 3 ? `${files.length} 个文件：${head} …` : head;
  }
  const flat = (entry.text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** "刚刚" / "3 分钟前" / "2 小时前" / "5 天前". */
export function relativeTime(then: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/**
 * Filter entries by a query: every whitespace-separated term must appear
 * (case-insensitive) in the text / file paths / "图片"/"image" label. An empty
 * query keeps everything. Order stays newest first.
 */
export function searchClipboard(entries: ClipboardEntry[], query: string, limit = 60): ClipboardEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const result: ClipboardEntry[] = [];
  for (const entry of entries) {
    if (terms.length > 0) {
      const haystack = (
        entry.kind === "image"
          ? `图片 image ${entry.width ?? ""}x${entry.height ?? ""}`
          : entry.kind === "files"
            ? `文件 file ${(entry.files ?? []).join(" ")}`
            : entry.text ?? ""
      ).toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) continue;
    }
    result.push(entry);
    if (result.length >= limit) break;
  }
  return result;
}

/** Parse a persisted index defensively; malformed rows are dropped. */
export function parseClipboardIndex(raw: unknown): ClipboardEntry[] {
  if (!Array.isArray(raw)) return [];
  const result: ClipboardEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const value = item as Record<string, unknown>;
    if (typeof value.id !== "string" || !/^[a-z0-9-]+$/i.test(value.id)) continue;
    if (value.kind !== "text" && value.kind !== "files" && value.kind !== "image") continue;
    if (typeof value.hash !== "string") continue;
    const copiedAt = typeof value.copiedAt === "number" ? value.copiedAt : 0;
    const entry: ClipboardEntry = {
      id: value.id,
      kind: value.kind,
      hash: value.hash,
      copiedAt,
      createdAt: typeof value.createdAt === "number" ? value.createdAt : copiedAt,
    };
    if (value.kind === "text") {
      if (typeof value.text !== "string") continue;
      entry.text = value.text;
    } else if (value.kind === "files") {
      if (!Array.isArray(value.files)) continue;
      entry.files = value.files.filter((file): file is string => typeof file === "string");
      if (entry.files.length === 0) continue;
    } else {
      entry.width = typeof value.width === "number" ? value.width : 0;
      entry.height = typeof value.height === "number" ? value.height : 0;
      if (typeof value.thumbnail === "string" && value.thumbnail.startsWith("data:image/")) {
        entry.thumbnail = value.thumbnail;
      }
    }
    result.push(entry);
  }
  return result;
}
