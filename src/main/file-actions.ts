import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  clampQuality,
  compressFormatFor,
  extensionFor,
  HASH_ALGORITHMS,
  resizeTarget,
  type CompressFormat,
  type HashAlgorithm,
  type ResizeOptions,
} from "../core/file-actions";
import { resolveOutputPath } from "../core/file-convert";

export type FileHashes = Record<HashAlgorithm, string>;

/**
 * MD5 / SHA-1 / SHA-256 of a file in one streaming pass. `onProgress` gets the
 * bytes read so far; `signal` aborts a long hash (large ISO etc.).
 */
export function hashFile(
  file: string,
  onProgress?: (read: number) => void,
  signal?: AbortSignal,
): Promise<FileHashes> {
  return new Promise((resolve, reject) => {
    const hashes = HASH_ALGORITHMS.map((algorithm) => createHash(algorithm));
    const stream = createReadStream(file, { highWaterMark: 1024 * 1024 });
    let read = 0;
    let lastReport = 0;
    const abort = () => stream.destroy(new Error("已取消"));
    signal?.addEventListener("abort", abort, { once: true });
    stream.on("data", (chunk) => {
      const buffer = chunk as Buffer;
      for (const hash of hashes) hash.update(buffer);
      read += buffer.length;
      const now = Date.now();
      if (onProgress && now - lastReport > 150) {
        lastReport = now;
        onProgress(read);
      }
    });
    stream.on("error", (error) => {
      signal?.removeEventListener("abort", abort);
      reject(error);
    });
    stream.on("end", () => {
      signal?.removeEventListener("abort", abort);
      const result = {} as FileHashes;
      HASH_ALGORITHMS.forEach((algorithm, index) => {
        result[algorithm] = hashes[index].digest("hex");
      });
      resolve(result);
    });
  });
}

export interface ImageJob {
  /** Re-encode with this quality (1–100); also applies to resize output. */
  quality: number;
  resize: ResizeOptions;
  /** Output encoder; null keeps the source format. */
  format: CompressFormat | null;
  /** Strip EXIF / GPS and other metadata (on by default). */
  stripMetadata: boolean;
}

export interface ImageJobResult {
  input: string;
  output?: string;
  before: number;
  after?: number;
  width?: number;
  height?: number;
  error?: string;
  /** The re-encoded file was larger than the source, so nothing was written. */
  skippedLarger?: boolean;
}

export function isProcessableImage(file: string): boolean {
  return compressFormatFor(path.extname(file)) !== null;
}

/**
 * Compress and/or resize one image with sharp. The source is never touched:
 * the result goes next to it as "<name>_compressed.<ext>" (or "_<w>x<h>" when
 * resized), with " (1)" … on collision. When only compressing and the result
 * is not smaller than the source, nothing is written.
 */
export async function processImage(input: string, job: ImageJob): Promise<ImageJobResult> {
  const before = (await stat(input)).size;
  const sourceExt = path.extname(input).slice(1);
  const format = job.format ?? compressFormatFor(sourceExt);
  if (!format) return { input, before, error: "不支持的图片格式" };
  const image = sharp(input, { animated: false }).autoOrient();
  const meta = await image.metadata();
  const oriented = (meta.orientation ?? 1) >= 5
    ? { width: meta.height ?? 0, height: meta.width ?? 0 }
    : { width: meta.width ?? 0, height: meta.height ?? 0 };
  const target = resizeTarget(oriented, job.resize);
  const resized = target.width !== oriented.width || target.height !== oriented.height;
  let pipeline = resized ? image.resize(target.width, target.height, { fit: "fill" }) : image;
  if (!job.stripMetadata) pipeline = pipeline.keepMetadata();
  const quality = clampQuality(job.quality);
  if (format === "jpeg") pipeline = pipeline.jpeg({ quality, mozjpeg: true });
  else if (format === "png") pipeline = pipeline.png({ compressionLevel: 9, palette: quality < 100, quality, effort: 8 });
  else if (format === "webp") pipeline = pipeline.webp({ quality, effort: 5 });
  else pipeline = pipeline.avif({ quality: Math.max(1, quality - 15), effort: 5 });
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  const sameFormat = compressFormatFor(sourceExt) === format;
  if (!resized && sameFormat && data.length >= before) {
    return { input, before, after: data.length, width: info.width, height: info.height, skippedLarger: true };
  }
  const stem = path.basename(input, path.extname(input));
  const suffix = resized ? `_${info.width}x${info.height}` : "_compressed";
  const output = resolveOutputPath(path.dirname(input), `${stem}${suffix}`, extensionFor(format, sourceExt), existsSync);
  await writeFile(output, data, { flag: "wx" });
  return { input, output, before, after: data.length, width: info.width, height: info.height };
}
