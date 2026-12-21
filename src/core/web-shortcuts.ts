export interface WebShortcut {
  id: string;
  /** Keyword typed before the search terms, e.g. "bd". */
  keyword: string;
  title: string;
  /** URL with {query} where the encoded search terms go. */
  url: string;
}

export const WEB_SHORTCUT_LIMIT = 200;

export const DEFAULT_WEB_SHORTCUTS: WebShortcut[] = [
  { id: "baidu", keyword: "bd", title: "百度", url: "https://www.baidu.com/s?wd={query}" },
  { id: "google", keyword: "gg", title: "Google", url: "https://www.google.com/search?q={query}" },
  { id: "bing", keyword: "bing", title: "必应", url: "https://www.bing.com/search?q={query}" },
  { id: "github", keyword: "gh", title: "GitHub", url: "https://github.com/search?q={query}" },
  {
    id: "bilibili",
    keyword: "bili",
    title: "哔哩哔哩",
    url: "https://search.bilibili.com/all?keyword={query}",
  },
  { id: "zhihu", keyword: "zh", title: "知乎", url: "https://www.zhihu.com/search?q={query}" },
  {
    id: "taobao",
    keyword: "tb",
    title: "淘宝",
    url: "https://s.taobao.com/search?q={query}",
  },
  { id: "jd", keyword: "jd", title: "京东", url: "https://search.jd.com/Search?keyword={query}" },
  {
    id: "douban",
    keyword: "db",
    title: "豆瓣",
    url: "https://www.douban.com/search?q={query}",
  },
  {
    id: "npm",
    keyword: "npm",
    title: "npm",
    url: "https://www.npmjs.com/search?q={query}",
  },
  {
    id: "mdn",
    keyword: "mdn",
    title: "MDN",
    url: "https://developer.mozilla.org/zh-CN/search?q={query}",
  },
  {
    id: "translate",
    keyword: "gt",
    title: "Google 翻译",
    url: "https://translate.google.com/?sl=auto&tl=zh-CN&text={query}",
  },
];

/** Only web URLs can be opened; a {query} placeholder is optional. */
export function isValidShortcutUrl(url: string): boolean {
  try {
    const parsed = new URL(url.replace(/\{query\}/gi, "x"));
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Undefined (never saved) gives the defaults; a saved list is kept as is. */
export function normalizeWebShortcuts(value: unknown): WebShortcut[] {
  if (value === undefined) return DEFAULT_WEB_SHORTCUTS.map((item) => ({ ...item }));
  if (!Array.isArray(value)) return [];
  const result: WebShortcut[] = [];
  const ids = new Set<string>();
  const keywords = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const keyword = typeof raw.keyword === "string" ? raw.keyword.trim().replace(/\s+/g, "") : "";
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : keyword;
    const lower = keyword.toLowerCase();
    if (!id || !keyword || ids.has(id) || keywords.has(lower) || !isValidShortcutUrl(url)) continue;
    ids.add(id);
    keywords.add(lower);
    result.push({ id, keyword, title, url });
    if (result.length >= WEB_SHORTCUT_LIMIT) break;
  }
  return result;
}

export function buildShortcutUrl(shortcut: WebShortcut, terms: string): string {
  const encoded = encodeURIComponent(terms.trim());
  if (/\{query\}/i.test(shortcut.url)) return shortcut.url.replace(/\{query\}/gi, encoded);
  return shortcut.url;
}

export interface WebShortcutHit {
  shortcut: WebShortcut;
  terms: string;
  url: string;
}

/**
 * "bd 关键词" → the baidu shortcut with terms "关键词". The keyword must be
 * followed by whitespace and some terms, so typing "bd" alone does not take
 * over the normal search. A URL without {query} opens on the bare keyword too.
 */
export function matchWebShortcut(shortcuts: WebShortcut[], input: string): WebShortcutHit | null {
  const text = input.trim();
  const match = text.match(/^(\S+)(?:\s+([\s\S]+))?$/);
  if (!match) return null;
  const keyword = match[1].toLowerCase();
  const terms = (match[2] ?? "").trim();
  const shortcut = shortcuts.find((item) => item.keyword.toLowerCase() === keyword);
  if (!shortcut) return null;
  const takesQuery = /\{query\}/i.test(shortcut.url);
  if (takesQuery && !terms) return null;
  if (!takesQuery && terms) return null;
  return { shortcut, terms, url: buildShortcutUrl(shortcut, terms) };
}
