/**
 * Pure helpers for the file actions (hash, image compress / resize). The
 * filesystem and sharp calls live in src/main/file-actions.ts.
 */

export const HASH_ALGORITHMS = ["md5", "sha1", "sha256"] as const;
export type HashAlgorithm = (typeof HASH_ALGORITHMS)[number];

const HASH_LENGTHS: Record<HashAlgorithm, number> = { md5: 32, sha1: 40, sha256: 64 };

/** Lowercase hex without spaces / colons / a "sha256:" style prefix; "" when not hex. */
export function normalizeHash(text: string): string {
  const value = text.trim().replace(/^(md5|sha-?1|sha-?256)\s*[:=]\s*/i, "").replace(/[\s:-]/g, "").toLowerCase();
  return /^[0-9a-f]+$/.test(value) ? value : "";
}

/** Which algorithm a pasted checksum belongs to, judged by its length. */
export function hashAlgorithmFor(text: string): HashAlgorithm | null {
  const value = normalizeHash(text);
  for (const algorithm of HASH_ALGORITHMS) if (value.length === HASH_LENGTHS[algorithm]) return algorithm;
  return null;
}

/**
 * Compare a pasted checksum with computed hashes. "match" / "mismatch" when the
 * algorithm is known from its length; "unknown" for text that is not a hash.
 */
export function compareHash(
  expected: string,
  hashes: Partial<Record<HashAlgorithm, string>>,
): { result: "match" | "mismatch" | "unknown" | "empty"; algorithm: HashAlgorithm | null } {
  if (!expected.trim()) return { result: "empty", algorithm: null };
  const algorithm = hashAlgorithmFor(expected);
  if (!algorithm) return { result: "unknown", algorithm: null };
  const actual = hashes[algorithm];
  if (!actual) return { result: "unknown", algorithm };
  return { result: actual.toLowerCase() === normalizeHash(expected) ? "match" : "mismatch", algorithm };
}

export interface ImageSize {
  width: number;
  height: number;
}

export type ResizeMode = "none" | "percent" | "width" | "height" | "fit";

export interface ResizeOptions {
  mode: ResizeMode;
  /** percent for "percent"; pixels for "width" / "height". */
  value?: number;
  /** box for "fit": the image is scaled down to fit inside it. */
  maxWidth?: number;
  maxHeight?: number;
  /** Allow scaling up (off by default: a 300px image asked to be 800px stays 300px). */
  enlarge?: boolean;
}

const MAX_SIDE = 30_000;

/** Output size for the resize options, keeping the aspect ratio. */
export function resizeTarget(size: ImageSize, options: ResizeOptions): ImageSize {
  const { width, height } = size;
  if (width <= 0 || height <= 0) return { width, height };
  let scale = 1;
  const positive = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
  if (options.mode === "percent") {
    const percent = positive(options.value);
    if (percent) scale = percent / 100;
  } else if (options.mode === "width") {
    const target = positive(options.value);
    if (target) scale = target / width;
  } else if (options.mode === "height") {
    const target = positive(options.value);
    if (target) scale = target / height;
  } else if (options.mode === "fit") {
    const maxWidth = positive(options.maxWidth);
    const maxHeight = positive(options.maxHeight);
    const scales = [maxWidth ? maxWidth / width : Infinity, maxHeight ? maxHeight / height : Infinity];
    const fit = Math.min(...scales);
    if (Number.isFinite(fit)) scale = fit;
  }
  if (!options.enlarge) scale = Math.min(scale, 1);
  const out = {
    width: Math.max(1, Math.min(MAX_SIDE, Math.round(width * scale))),
    height: Math.max(1, Math.min(MAX_SIDE, Math.round(height * scale))),
  };
  return out;
}

export type CompressFormat = "jpeg" | "png" | "webp" | "avif";

/** Encoder used when compressing a file with this extension; null when unsupported. */
export function compressFormatFor(ext: string): CompressFormat | null {
  switch (ext.replace(/^\./, "").toLowerCase()) {
    case "jpg":
    case "jpeg":
    case "jfif":
      return "jpeg";
    case "png":
      return "png";
    case "webp":
      return "webp";
    case "avif":
      return "avif";
    default:
      return null;
  }
}

/** File extension to write for an encoder, preferring the source spelling ("jpeg" stays "jpeg"). */
export function extensionFor(format: CompressFormat, sourceExt: string): string {
  const source = sourceExt.replace(/^\./, "").toLowerCase();
  if (compressFormatFor(source) === format) return source;
  return format === "jpeg" ? "jpg" : format;
}

export function clampQuality(value: unknown, fallback = 80): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(1, Math.min(100, Math.round(number)));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

/** "1.2 MB → 340 KB（-72%）" style summary. */
export function sizeChangeText(before: number, after: number): string {
  if (before <= 0) return `${formatBytes(before)} → ${formatBytes(after)}`;
  const percent = Math.round(((after - before) / before) * 100);
  const sign = percent > 0 ? "+" : "";
  return `${formatBytes(before)} → ${formatBytes(after)}（${sign}${percent}%）`;
}
