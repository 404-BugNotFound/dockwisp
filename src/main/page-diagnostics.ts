import path from "node:path";

export type PageProblemKind = "console-error" | "preload-error" | "load-failed" | "renderer-gone";

export interface PageProblem {
  /** Page name, e.g. "superpanel" for src/renderer/tools/superpanel.html. */
  page: string;
  kind: PageProblemKind;
  message: string;
  /** Script URL, preload path or page URL; only its file name is kept. */
  source?: string;
  line?: number;
}

const MESSAGE_LIMIT = 200;
// V8 quotes the offending input in some errors (e.g. JSON.parse); keep short
// quoted identifiers such as 'tool' but blank anything long enough to be data.
const LONG_QUOTED = /(["'`])[^"'`]{33,}\1/g;

function fileName(source: string): string {
  const bare = source.split(/[?#]/, 1)[0];
  let decoded = bare;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    // Keep the raw text.
  }
  return path.win32.basename(decoded);
}

/**
 * One log line for a page problem: page, kind, file:line and the message cut to
 * one short line. The message is the error text only; callers never pass page
 * content, selections or clipboard text.
 */
export function formatPageProblem(problem: PageProblem): string {
  const source = problem.source ? fileName(problem.source) : "";
  const location = source ? ` source=${source}${problem.line ? `:${problem.line}` : ""}` : "";
  let message = problem.message.replace(/\s+/g, " ").replace(LONG_QUOTED, "$1…$1").trim();
  if (message.length > MESSAGE_LIMIT) message = `${message.slice(0, MESSAGE_LIMIT)}…`;
  return `page=${problem.page} kind=${problem.kind}${location} message=${message}`;
}

/**
 * Drops a line identical to one admitted less than `windowMs` ago. The next
 * admitted copy carries how many were dropped in between.
 */
export class PageProblemLimiter {
  private readonly seen = new Map<string, { until: number; suppressed: number }>();

  constructor(
    private readonly windowMs = 60_000,
    private readonly maxKeys = 200,
  ) {}

  /**
   * The line to write, or null while a line with the same key is being
   * suppressed. `key` defaults to the line itself.
   */
  admit(line: string, now = Date.now(), key = line): string | null {
    const entry = this.seen.get(key);
    if (entry && now < entry.until) {
      entry.suppressed += 1;
      return null;
    }
    const suppressed = entry?.suppressed ?? 0;
    this.seen.delete(key);
    if (this.seen.size >= this.maxKeys) {
      for (const [seenKey, value] of this.seen) {
        if (value.until <= now) this.seen.delete(seenKey);
      }
      if (this.seen.size >= this.maxKeys) {
        const oldest = this.seen.keys().next().value;
        if (oldest !== undefined) this.seen.delete(oldest);
      }
    }
    this.seen.set(key, { until: now + this.windowMs, suppressed: 0 });
    return suppressed > 0 ? `${line} (suppressed ${suppressed} repeats)` : line;
  }
}
