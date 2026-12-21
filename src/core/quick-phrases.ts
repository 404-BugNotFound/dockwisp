import { buildSearchForms, scoreQuery } from "./matcher";

export interface QuickPhrase {
  id: string;
  /** Short keyword typed in the launcher, e.g. "addr". May be empty. */
  abbr: string;
  title: string;
  content: string;
}

export const QUICK_PHRASE_LIMIT = 500;
const CONTENT_LIMIT = 20_000;

export function normalizeQuickPhrases(value: unknown): QuickPhrase[] {
  if (!Array.isArray(value)) return [];
  const result: QuickPhrase[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const abbr = typeof raw.abbr === "string" ? raw.abbr.trim().replace(/\s+/g, "") : "";
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    const content = typeof raw.content === "string" ? raw.content.slice(0, CONTENT_LIMIT) : "";
    if (!id || seen.has(id) || !content || (!abbr && !title)) continue;
    seen.add(id);
    result.push({ id, abbr, title, content });
    if (result.length >= QUICK_PHRASE_LIMIT) break;
  }
  return result;
}

export interface PhraseContext {
  now: Date;
  clipboard: () => string;
}

const pad = (value: number): string => String(value).padStart(2, "0");
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** Variables usable in phrase content; shown in the settings help text. */
export const PHRASE_VARIABLES = [
  "{date}",
  "{time}",
  "{datetime}",
  "{year}",
  "{month}",
  "{day}",
  "{weekday}",
  "{clipboard}",
];

/**
 * Replace {date} {time} {datetime} {year} {month} {day} {weekday} {clipboard}
 * in phrase content. Unknown names stay as typed; "{{" and "}}" give literal
 * braces. The clipboard is read only when the phrase uses it.
 */
export function expandPhrase(content: string, context: PhraseContext): string {
  const { now } = context;
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  let clipboardText: string | null = null;
  return content.replace(/\{\{|\}\}|\{(\w+)\}/g, (whole, name: string | undefined) => {
    if (whole === "{{") return "{";
    if (whole === "}}") return "}";
    switch (name?.toLowerCase()) {
      case "date":
        return date;
      case "time":
        return time;
      case "datetime":
        return `${date} ${time}`;
      case "year":
        return String(now.getFullYear());
      case "month":
        return pad(now.getMonth() + 1);
      case "day":
        return pad(now.getDate());
      case "weekday":
        return `星期${WEEKDAYS[now.getDay()]}`;
      case "clipboard":
        clipboardText ??= context.clipboard();
        return clipboardText;
      default:
        return whole;
    }
  });
}

export interface QuickPhraseHit {
  phrase: QuickPhrase;
  score: number;
}

const formsCache = new Map<string, ReturnType<typeof buildSearchForms>>();
function titleForms(title: string): ReturnType<typeof buildSearchForms> {
  let forms = formsCache.get(title);
  if (!forms) {
    if (formsCache.size > 2_000) formsCache.clear();
    forms = buildSearchForms(title);
    formsCache.set(title, forms);
  }
  return forms;
}

/**
 * Phrases matching `query`: an exact abbreviation ranks first (it is what the
 * user set the abbreviation for), then abbreviation prefixes, then title
 * matches through the shared matcher (pinyin and initials included).
 */
export function matchQuickPhrases(phrases: QuickPhrase[], query: string): QuickPhraseHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits: QuickPhraseHit[] = [];
  for (const phrase of phrases) {
    const abbr = phrase.abbr.toLowerCase();
    let score = 0;
    if (abbr && abbr === needle) score = 1700;
    else if (abbr && needle.length >= 2 && abbr.startsWith(needle)) score = 1250;
    if (phrase.title) {
      const raw = scoreQuery(needle, titleForms(phrase.title));
      if (raw >= 500) score = Math.max(score, Math.min(1200, raw + 150));
    }
    if (score > 0) hits.push({ phrase, score });
  }
  return hits.sort((left, right) => right.score - left.score);
}
