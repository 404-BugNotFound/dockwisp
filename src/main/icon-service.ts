/**
 * Main-process client for the background icon worker. Keeps a session memo of
 * resolved icons, coalesces concurrent requests, resolves `.lnk` shortcuts
 * (an Electron shell API), and falls back to `app.getFileIcon` when no icon
 * resource could be read. The worker is stopped after a period of inactivity
 * so an idle running app does not keep its helper process and sharp loaded.
 */

import { shell, utilityProcess, type UtilityProcess } from "electron";
import { statSync } from "node:fs";
import path from "node:path";
import { ICON_CACHE_MAX_ENTRIES, trimIconCache } from "../core/icon-cache";
import type { IconShortcutDetails } from "./icon-extract";

interface ExtractResponse {
  type?: unknown;
  id?: unknown;
  url?: unknown;
  fallbackSource?: unknown;
  fallbackKey?: unknown;
  error?: unknown;
}

interface PendingRequest {
  resolve: (response: ExtractResponse | undefined) => void;
  timer: NodeJS.Timeout;
}

interface IconResolution {
  url?: string;
  /** Whether a miss is conclusive and safe to negative-cache. */
  rememberFailure: boolean;
}

export interface IconServiceOptions {
  /** File used by the worker to persist icons across launches. */
  cacheFile: string;
  /** Shell fallback: Electron's `app.getFileIcon` wrapped as a data URL. */
  shellIcon: (source: string) => Promise<string | undefined>;
  workerPath?: string;
  /** Idle time before the worker process is stopped to free its memory. */
  idleStopMs?: number;
  /** Timeout for one worker extraction request. */
  workerTimeoutMs?: number;
  /** Timeout for the main-process shell fallback lookup. */
  shellTimeoutMs?: number;
  /** Pause between background prewarm items. */
  prewarmGapMs?: number;
  /** How long a failed icon lookup is remembered without spawning a new attempt. */
  failureTtlMs?: number;
  /** Test hook: create the worker process instead of using utilityProcess.fork. */
  spawnWorker?: (workerPath: string, env: NodeJS.ProcessEnv) => UtilityProcess;
}

const DEFAULT_IDLE_STOP_MS = 2 * 60_000;
const DEFAULT_WORKER_TIMEOUT_MS = 4_000;
const DEFAULT_SHELL_TIMEOUT_MS = 2_000;
const DEFAULT_PREWARM_GAP_MS = 15;
const DEFAULT_FAILURE_TTL_MS = 60_000;
const MAX_REMEMBERED_FAILURES = 500;
const MAX_REMEMBERED_SHORTCUTS = 500;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, ms);
    timer.unref?.();
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

export class IconService {
  private readonly memory = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<string | undefined>>();
  private readonly failures = new Map<string, number>();
  private readonly shortcuts = new Map<
    string,
    { mtimeMs: number; details: IconShortcutDetails }
  >();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly prewarmQueue: string[] = [];
  private readonly prewarmQueued = new Set<string>();
  private prewarmRunning = false;
  private worker: UtilityProcess | null = null;
  private starting: Promise<UtilityProcess | null> | null = null;
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  private readonly workerPath: string;
  private readonly idleStopMs: number;
  private readonly workerTimeoutMs: number;
  private readonly shellTimeoutMs: number;
  private readonly prewarmGapMs: number;
  private readonly failureTtlMs: number;

  constructor(private readonly options: IconServiceOptions) {
    this.workerPath = options.workerPath ?? path.join(__dirname, "icon-worker.js");
    this.idleStopMs = options.idleStopMs ?? DEFAULT_IDLE_STOP_MS;
    this.workerTimeoutMs = options.workerTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
    this.shellTimeoutMs = options.shellTimeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
    this.prewarmGapMs = options.prewarmGapMs ?? DEFAULT_PREWARM_GAP_MS;
    this.failureTtlMs = options.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
  }

  /**
   * Return an already-resolved icon synchronously, refreshing its recency.
   * Search responses use this so uncached icons never block the IPC reply.
   */
  peek(filePath: string): string | undefined {
    if (!filePath) return undefined;
    const cached = this.memory.get(filePath);
    if (cached === undefined) return undefined;
    this.memory.delete(filePath);
    this.memory.set(filePath, cached);
    return cached;
  }

  /**
   * Resolve the icon for `filePath` as a PNG data URL. Resolves to undefined
   * when the path is missing or no icon could be extracted. Recent failures
   * are remembered briefly so repeated searches do not retry slow lookups.
   */
  load(filePath: string): Promise<string | undefined> {
    if (!filePath || this.disposed) return Promise.resolve(undefined);
    const cached = this.memory.get(filePath);
    if (cached) {
      this.memory.delete(filePath);
      this.memory.set(filePath, cached);
      return Promise.resolve(cached);
    }
    const failedUntil = this.failures.get(filePath);
    if (failedUntil !== undefined) {
      if (failedUntil > Date.now()) return Promise.resolve(undefined);
      this.failures.delete(filePath);
    }
    const running = this.inflight.get(filePath);
    if (running) return running;
    const task = this.resolve(filePath)
      .then((resolution) => {
        if (resolution.url) {
          this.memory.delete(filePath);
          this.memory.set(filePath, resolution.url);
          trimIconCache(this.memory, ICON_CACHE_MAX_ENTRIES);
          this.failures.delete(filePath);
        } else if (resolution.rememberFailure && !this.disposed) {
          this.rememberFailure(filePath);
        }
        return resolution.url;
      })
      .finally(() => {
        this.inflight.delete(filePath);
        this.scheduleIdleStop();
      });
    this.inflight.set(filePath, task);
    return task;
  }

  /**
   * Warm icons in the background, one at a time, so startup never floods the
   * shell/disk and a user search request is never queued behind a batch.
   */
  prewarm(filePaths: readonly string[]): void {
    if (this.disposed) return;
    for (const filePath of filePaths) {
      if (!filePath || this.memory.has(filePath)) continue;
      if (this.inflight.has(filePath) || this.prewarmQueued.has(filePath)) continue;
      this.prewarmQueued.add(filePath);
      this.prewarmQueue.push(filePath);
    }
    if (this.prewarmQueue.length > 0) void this.drainPrewarm();
  }

  /** Stop the worker and resolve outstanding requests; call on app quit. */
  dispose(): void {
    this.disposed = true;
    this.cancelIdleStop();
    this.prewarmQueue.length = 0;
    this.prewarmQueued.clear();
    this.rejectPending();
    const worker = this.worker;
    this.worker = null;
    this.starting = null;
    try {
      worker?.kill();
    } catch {
      // Already exited.
    }
  }

  private async resolve(filePath: string): Promise<IconResolution> {
    const shortcut =
      path.extname(filePath).toLowerCase() === ".lnk" ? this.readShortcut(filePath) : undefined;
    const response = await this.requestExtract(filePath, shortcut);
    // No response means the worker timed out or was unavailable: retryable,
    // not a conclusive "no icon".
    if (!response) return { rememberFailure: false };
    if (typeof response.url === "string") {
      return { url: response.url, rememberFailure: false };
    }
    if (typeof response.fallbackSource !== "string") {
      return { rememberFailure: !response.error };
    }
    const fallbackUrl = await withTimeout(
      this.options.shellIcon(response.fallbackSource).catch(() => undefined),
      this.shellTimeoutMs,
    );
    if (!fallbackUrl) return { rememberFailure: true };
    if (typeof response.fallbackKey === "string") {
      this.storeIcon(response.fallbackKey, fallbackUrl);
    }
    return { url: fallbackUrl, rememberFailure: false };
  }

  private rememberFailure(filePath: string): void {
    if (this.failureTtlMs <= 0) return;
    this.failures.delete(filePath);
    if (this.failures.size >= MAX_REMEMBERED_FAILURES) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
    this.failures.set(filePath, Date.now() + this.failureTtlMs);
  }

  private readShortcut(filePath: string): IconShortcutDetails | undefined {
    const key = filePath.toLowerCase();
    let mtimeMs: number;
    try {
      mtimeMs = statSync(filePath).mtimeMs;
    } catch {
      this.shortcuts.delete(key);
      return undefined;
    }
    const cached = this.shortcuts.get(key);
    if (cached && cached.mtimeMs === mtimeMs) return cached.details;
    let details: IconShortcutDetails;
    try {
      const link = shell.readShortcutLink(filePath);
      details = {
        ...(link.icon ? { icon: link.icon } : {}),
        ...(link.iconIndex !== undefined ? { iconIndex: link.iconIndex } : {}),
        ...(link.target ? { target: link.target } : {}),
      };
    } catch {
      // Do not cache a transient shell failure as a permanent miss; retry on
      // the next resolution.
      this.shortcuts.delete(key);
      return undefined;
    }
    this.shortcuts.delete(key);
    if (this.shortcuts.size >= MAX_REMEMBERED_SHORTCUTS) {
      const oldest = this.shortcuts.keys().next().value;
      if (oldest !== undefined) this.shortcuts.delete(oldest);
    }
    this.shortcuts.set(key, { mtimeMs, details });
    return details;
  }

  private async requestExtract(
    filePath: string,
    shortcut: IconShortcutDetails | undefined,
  ): Promise<ExtractResponse | undefined> {
    const worker = await this.ensureWorker();
    if (!worker || this.disposed) return undefined;
    const id = this.nextId++;
    return new Promise<ExtractResponse | undefined>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // A missed deadline means the serial worker is stuck (slow network
        // shortcut, blocked disk); kill it so queued icons are not blocked
        // behind it. Timeouts are not negative-cached.
        this.restartWorker();
        resolve(undefined);
      }, this.workerTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, timer });
      try {
        worker.postMessage({ type: "extract", id, filePath, shortcut });
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(undefined);
      }
    });
  }

  private storeIcon(key: string, url: string): void {
    const worker = this.worker;
    if (!worker || worker.pid === undefined) return;
    try {
      worker.postMessage({ type: "store", key, url });
    } catch {
      // The worker exited; the cache entry is simply skipped.
    }
  }

  private ensureWorker(): Promise<UtilityProcess | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.worker && this.worker.pid !== undefined) return Promise.resolve(this.worker);
    if (this.starting) return this.starting;
    this.cancelIdleStop();
    let child: UtilityProcess;
    try {
      const env = { ...process.env, DOCKWISP_ICON_CACHE_FILE: this.options.cacheFile };
      child = this.options.spawnWorker
        ? this.options.spawnWorker(this.workerPath, env)
        : utilityProcess.fork(this.workerPath, [], {
            env,
            serviceName: "Dockwisp Icons",
            stdio: ["ignore", "ignore", "pipe"],
          });
    } catch {
      return Promise.resolve(null);
    }
    this.worker = child;
    child.on("message", (message: unknown) => this.handleMessage(message));
    child.stderr?.on("data", (data) => {
      const detail = String(data).trim();
      if (detail) console.error(`[Dockwisp Icons] ${detail}`);
    });
    child.on("exit", (code) => this.handleExit(child, code));

    const starting = new Promise<UtilityProcess | null>((resolve) => {
      let settled = false;
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        resolve(child);
      });
      child.once("exit", () => {
        if (settled) return;
        settled = true;
        resolve(null);
      });
    });
    this.starting = starting;
    const clearStarting = () => {
      if (this.starting === starting) this.starting = null;
    };
    void starting.then(clearStarting, clearStarting);
    return starting;
  }

  private handleMessage(message: unknown): void {
    if (!message || typeof message !== "object") return;
    const response = message as ExtractResponse;
    if (response.type !== "result" || typeof response.id !== "number") return;
    const pending = this.pending.get(response.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(response.id);
    pending.resolve(response);
  }

  private handleExit(child: UtilityProcess, _code: number): void {
    if (this.worker !== child) return;
    this.worker = null;
    this.starting = null;
    this.rejectPending();
    this.scheduleIdleStop();
  }

  /** Drop a stuck worker; its pending requests resolve as unavailable. */
  private restartWorker(): void {
    const worker = this.worker;
    this.worker = null;
    this.starting = null;
    this.rejectPending();
    try {
      worker?.kill();
    } catch {
      // Already exited.
    }
  }

  private rejectPending(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve(undefined);
    }
    this.pending.clear();
  }

  private async drainPrewarm(): Promise<void> {
    if (this.prewarmRunning) return;
    this.prewarmRunning = true;
    this.cancelIdleStop();
    try {
      while (this.prewarmQueue.length > 0 && !this.disposed) {
        const next = this.prewarmQueue.shift() as string;
        this.prewarmQueued.delete(next);
        if (this.memory.has(next)) continue;
        await this.load(next);
        if (this.prewarmGapMs > 0 && this.prewarmQueue.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.prewarmGapMs));
        }
      }
    } finally {
      this.prewarmRunning = false;
      this.scheduleIdleStop();
    }
  }

  private cancelIdleStop(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private scheduleIdleStop(): void {
    if (this.disposed) return;
    this.cancelIdleStop();
    if (!this.worker) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size > 0 || this.inflight.size > 0 || this.prewarmRunning) {
        this.scheduleIdleStop();
        return;
      }
      const worker = this.worker;
      this.worker = null;
      try {
        worker?.kill();
      } catch {
        // Already exited.
      }
    }, this.idleStopMs);
    this.idleTimer.unref?.();
  }
}
