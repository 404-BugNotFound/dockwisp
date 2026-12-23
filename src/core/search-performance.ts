/** Number of result rows visible without scrolling in the launcher. */
export const SEARCH_VISIBLE_ROWS = 8;

const DIAGNOSTIC_STAGES = new Set([
  "input",
  "search",
  "render",
  "longtask",
  "renderer-stall",
]);

const DIAGNOSTIC_NUMBER_FIELDS = [
  "eventDelayMs",
  "inputToPaintMs",
  "ipcMs",
  "renderMs",
  "paintMs",
  "durationMs",
  "results",
] as const;

/**
 * Convert an untrusted renderer timing report into a log-safe line. Query text,
 * clipboard data and any other fields are deliberately ignored.
 */
export function rendererSearchDiagnostic(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const stage = typeof value.stage === "string" && DIAGNOSTIC_STAGES.has(value.stage)
    ? value.stage
    : null;
  if (!stage) return null;
  const details: string[] = [];
  for (const field of DIAGNOSTIC_NUMBER_FIELDS) {
    const number = value[field];
    if (typeof number === "number" && Number.isFinite(number) && number >= 0) {
      details.push(`${field}=${Math.round(number)}`);
    }
  }
  return details.length > 0 ? `renderer ${stage} ${details.join(" ")}` : null;
}

/** Period of the launcher renderer's event-loop probe. */
export const RENDERER_PROBE_INTERVAL_MS = 250;
/** Probe delay above which the renderer reports a stall. */
export const RENDERER_STALL_MIN_MS = 200;

/**
 * Baseline of the renderer event-loop probe. `visibility` is a counter the
 * page bumps on every visibilitychange, so a baseline taken before the
 * launcher was hidden is never compared with a tick taken after. `hidden`
 * marks a baseline taken while hidden: a throttled timer can run after the
 * window is shown again but before the visibilitychange event arrives.
 */
export interface RendererProbe {
  at: number;
  visibility: number;
  hidden: boolean;
}

/**
 * Evaluate one probe tick. While the launcher is hidden Chromium throttles
 * its timers (about 1 s, then once a minute after five minutes) and pauses
 * requestAnimationFrame, so delays measured across a hidden period are not
 * stalls. Such ticks only move the baseline.
 */
export function sampleRendererProbe(
  probe: RendererProbe,
  now: number,
  visibility: number,
  hidden: boolean,
): { probe: RendererProbe; stallMs: number | null } {
  const next = { at: now, visibility, hidden };
  if (hidden || probe.hidden || probe.visibility !== visibility) return { probe: next, stallMs: null };
  const delay = now - probe.at - RENDERER_PROBE_INTERVAL_MS;
  return { probe: next, stallMs: delay > RENDERER_STALL_MIN_MS ? delay : null };
}

export interface SearchTiming {
  inputToPaintMs: number;
  ipcMs: number;
  renderMs: number;
  paintMs: number;
}

/**
 * Whether a search timing is worth logging. A search that started before the
 * launcher was hidden, or painted after it was shown again, measures the
 * hidden time instead of the search, so it is skipped.
 */
export function shouldReportSearchTiming(
  timing: SearchTiming,
  startVisibility: number,
  endVisibility: number,
  hidden: boolean,
): boolean {
  if (hidden || startVisibility !== endVisibility) return false;
  return timing.ipcMs > 50 || timing.renderMs > 16 || timing.paintMs > 32 || timing.inputToPaintMs > 50;
}
