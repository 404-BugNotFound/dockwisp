/**
 * Background icon worker (Electron utilityProcess). Extracts app/file icons,
 * encodes 64px PNG data URLs and keeps a bounded on-disk cache so the main
 * process never parses executables, reads icon files or PNG-encodes on its
 * event loop.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseIconCache, serializeIconCache } from "../core/icon-cache";
import {
  planIconExtraction,
  renderIconCandidate,
  type IconShortcutDetails,
} from "./icon-extract";

interface ExtractRequest {
  type: "extract";
  id: number;
  filePath: string;
  shortcut?: IconShortcutDetails;
}

interface StoreRequest {
  type: "store";
  key: string;
  url: string;
}

type WorkerRequest = ExtractRequest | StoreRequest;

interface ExtractResponse {
  type: "result";
  id: number;
  /** PNG data URL when extraction succeeded. */
  url?: string;
  /** Set when the main process must try Electron's shell icon lookup. */
  fallbackSource?: string;
  fallbackKey?: string;
  error?: string;
}

const FLUSH_DELAY_MS = 400;
const FLUSH_RETRY_MS = 5_000;

const parentPort = process.parentPort;
if (!parentPort) throw new Error("Icon worker requires an Electron parent port");

const cacheFile = process.env.DOCKWISP_ICON_CACHE_FILE || undefined;
let cache = new Map<string, string>();
let dirty = false;
let flushTimer: NodeJS.Timeout | null = null;
let flushing: Promise<void> | null = null;

const cacheReady: Promise<void> = (async () => {
  if (!cacheFile) return;
  try {
    cache = parseIconCache(await readFile(cacheFile, "utf8"));
  } catch {
    cache = new Map();
  }
})();

async function flushCache(): Promise<void> {
  if (!cacheFile || !dirty) return;
  if (flushing) {
    await flushing;
    if (dirty) await flushCache();
    return;
  }
  dirty = false;
  const text = serializeIconCache(cache);
  flushing = (async () => {
    let temporary: string | undefined;
    try {
      await mkdir(path.dirname(cacheFile), { recursive: true });
      // Unique per process and write so a retired worker finishing a write
      // cannot collide with its replacement.
      temporary = `${cacheFile}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(temporary, text, "utf8");
      await rename(temporary, cacheFile);
      temporary = undefined;
    } catch {
      // Keep the entries in memory and retry; another worker may hold the file.
      if (temporary) await unlink(temporary).catch(() => undefined);
      dirty = true;
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          void flushCache();
        }, FLUSH_RETRY_MS);
        flushTimer.unref?.();
      }
    } finally {
      flushing = null;
    }
  })();
  await flushing;
}

function rememberIcon(key: string, url: string): void {
  // Re-inserting moves the key to the newest end so trimming drops old icons.
  cache.delete(key);
  cache.set(key, url);
  dirty = true;
  if (!cacheFile || flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushCache();
  }, FLUSH_DELAY_MS);
  flushTimer.unref?.();
}

async function handleExtract(request: ExtractRequest): Promise<ExtractResponse> {
  try {
    await cacheReady;
    const plan = await planIconExtraction(request.filePath, request.shortcut);
    if (!plan) return { type: "result", id: request.id };
    for (const candidate of plan.candidates) {
      const cached = cache.get(candidate.cacheKey);
      if (cached) {
        return { type: "result", id: request.id, url: cached };
      }
      const url = await renderIconCandidate(candidate);
      if (url) {
        rememberIcon(candidate.cacheKey, url);
        return { type: "result", id: request.id, url };
      }
    }
    if (plan.fallbackKey) {
      const cached = cache.get(plan.fallbackKey);
      if (cached) return { type: "result", id: request.id, url: cached };
    }
    return {
      type: "result",
      id: request.id,
      fallbackSource: plan.fallbackSource,
      fallbackKey: plan.fallbackKey,
    };
  } catch (error) {
    return {
      type: "result",
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// Requests run one at a time: decoding icons is CPU/disk work and keeping the
// queue short means a user search never waits behind a batch of extractions.
let queue = Promise.resolve();

parentPort.on("message", (event) => {
  const request = event.data as Partial<WorkerRequest> | undefined;
  if (!request || typeof request !== "object") return;
  if (
    request.type === "store" &&
    typeof request.key === "string" &&
    typeof request.url === "string"
  ) {
    const key = request.key;
    const url = request.url;
    void cacheReady.then(() => {
      if (url.startsWith("data:image/")) rememberIcon(key, url);
    });
    return;
  }
  if (
    request.type !== "extract" ||
    typeof request.id !== "number" ||
    typeof request.filePath !== "string"
  ) {
    return;
  }
  const extract = request as ExtractRequest;
  queue = queue.then(async () => {
    try {
      const response = await handleExtract(extract);
      parentPort.postMessage(response);
    } catch (error) {
      parentPort.postMessage({
        type: "result",
        id: extract.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  queue = queue.catch(() => undefined);
});
