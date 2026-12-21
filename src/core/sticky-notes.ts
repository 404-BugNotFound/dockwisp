export interface StickyNote {
  id: string;
  /** Plain text; lines starting with "[ ] " or "[x] " are todo items. */
  text: string;
  color: string;
  pinned: boolean;
  updatedAt: number;
  bounds?: { x: number; y: number; width: number; height: number };
}

export const NOTE_COLORS = ["yellow", "green", "blue", "pink", "purple", "gray"];
export const NOTE_LIMIT = 200;
const TEXT_LIMIT = 100_000;

function normalizeBounds(value: unknown): StickyNote["bounds"] {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const numbers = ["x", "y", "width", "height"].map((key) => Number(raw[key]));
  if (numbers.some((item) => !Number.isFinite(item))) return undefined;
  const [x, y, width, height] = numbers.map(Math.round);
  if (width < 160 || height < 120 || width > 4000 || height > 4000) return undefined;
  return { x, y, width, height };
}

export function normalizeNotes(value: unknown): StickyNote[] {
  if (!Array.isArray(value)) return [];
  const result: StickyNote[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!/^[\w-]{1,64}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const color = typeof raw.color === "string" && NOTE_COLORS.includes(raw.color) ? raw.color : "yellow";
    result.push({
      id,
      text: typeof raw.text === "string" ? raw.text.slice(0, TEXT_LIMIT) : "",
      color,
      pinned: raw.pinned === true,
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
      bounds: normalizeBounds(raw.bounds),
    });
    if (result.length >= NOTE_LIMIT) break;
  }
  return result;
}

/** First non-empty line without the todo marker, for lists and window titles. */
export function noteTitle(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.replace(/^\s*\[[ xX]\]\s*/, "").trim())
    .find(Boolean);
  return line ? line.slice(0, 40) : "空白便签";
}

export function todoProgress(text: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*\[([ xX])\]/);
    if (!match) continue;
    total += 1;
    if (match[1] !== " ") done += 1;
  }
  return { done, total };
}
