import { createHash } from "node:crypto";

/** Bumped whenever the cache format or rendered icon output changes. */
export const ICON_CACHE_VERSION = 1;
/** Upper bound on cached icons; the oldest entries are dropped first. */
export const ICON_CACHE_MAX_ENTRIES = 800;

export interface IconCacheKeyParts {
  /** How the icon is produced: PE resource, ICO file, image file, or shell lookup. */
  kind: "pe" | "ico" | "image" | "shell";
  /** Absolute path of the file actually read for the icon. */
  source: string;
  mtimeMs: number;
  size: number;
  iconIndex?: number;
}

/**
 * Stable cache identity for one icon. The file's mtime and size invalidate the
 * entry when the executable/shortcut/icon file is updated in place.
 */
export function iconCacheKey(parts: IconCacheKeyParts): string {
  return createHash("sha1")
    .update(
      [
        parts.kind,
        parts.source.toLowerCase(),
        Math.round(parts.mtimeMs),
        parts.size,
        parts.iconIndex ?? 0,
      ].join("|"),
    )
    .digest("hex");
}

/** Drop the oldest entries until the cache fits within `maxEntries`. */
export function trimIconCache(
  cache: Map<string, string>,
  maxEntries = ICON_CACHE_MAX_ENTRIES,
): Map<string, string> {
  if (cache.size <= maxEntries) return cache;
  const excess = cache.size - maxEntries;
  let removed = 0;
  for (const key of cache.keys()) {
    cache.delete(key);
    removed += 1;
    if (removed >= excess) break;
  }
  return cache;
}

/**
 * Parse a persisted icon cache. Corrupt, foreign-version or invalid entries
 * are ignored rather than throwing, so a bad file only costs a cold cache.
 */
export function parseIconCache(
  raw: string,
  maxEntries = ICON_CACHE_MAX_ENTRIES,
): Map<string, string> {
  const result = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== "object") return result;
  const { version, entries } = parsed as { version?: unknown; entries?: unknown };
  if (version !== ICON_CACHE_VERSION || !Array.isArray(entries)) return result;
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [key, value] = entry as [unknown, unknown];
    if (typeof key !== "string" || !/^[0-9a-f]{40}$/.test(key)) continue;
    if (typeof value !== "string" || !value.startsWith("data:image/")) continue;
    // Re-inserting keeps the newest occurrence when a key appears twice.
    result.delete(key);
    result.set(key, value);
  }
  return trimIconCache(result, maxEntries);
}

/** Serialise the cache oldest-first, trimming to `maxEntries` afterwards. */
export function serializeIconCache(
  cache: Map<string, string>,
  maxEntries = ICON_CACHE_MAX_ENTRIES,
): string {
  trimIconCache(cache, maxEntries);
  return JSON.stringify({ version: ICON_CACHE_VERSION, entries: [...cache.entries()] });
}
