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
