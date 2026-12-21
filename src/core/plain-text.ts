/**
 * "Paste as plain text": turn whatever rich content is on the clipboard into
 * clean plain text before it is pasted into the foreground window.
 *
 * Copying from Word / a browser / an IDE usually fills both `text/html` and
 * `text/plain`; the HTML variant carries styling, indentation and non-breaking
 * spaces that survive as junk in a plain-text target. Everything here is pure
 * string work so the conversion rules can be tested.
 */

/** Characters that only add invisible noise to pasted text. */
const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

/** Tags whose content must not be pasted at all. */
const DROPPED_BLOCKS = ["script", "style", "head", "title", "noscript"];

/** Block-level tags that become a line break in plain text. */
const BLOCK_TAGS = [
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "nav",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "table",
  "ul",
  "ol",
  "dl",
  "figure",
  "form",
  "fieldset",
  "address",
  "hr",
];

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  laquo: "«",
  raquo: "»",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  times: "×",
  divide: "÷",
  plusmn: "±",
  permil: "‰",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  dag: "†",
  Dagger: "‡",
};

/** Decode the HTML entities that actually show up in copied text. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    const named = NAMED_ENTITIES[body];
    return named ?? whole;
  });
}

/**
 * Convert an HTML fragment to plain text: block tags become one line break,
 * list items get "- ", table cells are joined with tabs, `<br>` is a line
 * break, scripts and styles are dropped entirely. Blank lines survive only
 * inside `<pre>` (code), because everywhere else they are just block spacing.
 */
export function htmlToPlainText(html: string): string {
  let text = String(html ?? "");
  for (const tag of DROPPED_BLOCKS) {
    text = text.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "gi"), "");
  }
  // <pre> keeps its own line breaks and blank lines; park it aside meanwhile.
  const preBlocks: string[] = [];
  text = text.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_whole, body: string) => {
    preBlocks.push(body);
    return `\u0001${preBlocks.length - 1}\u0001`;
  });
  // Keep list structure readable before tags disappear.
  text = text.replace(/<li\b[^>]*>/gi, "\n- ");
  text = text.replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/gi, "\t");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  for (const tag of BLOCK_TAGS) {
    text = text.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi"), "\n");
  }
  // Any remaining tag is inline; drop it but keep its text.
  text = text.replace(/<[^>]+>/g, "");
  const cleaned = normalizePlainText(decodeEntities(text)).replace(/\n{2,}/g, "\n");
  return cleaned
    .replace(/\n*\u0001(\d+)\u0001\n*/g, (_whole, index: string) => {
      const body = normalizePlainText(decodeEntities(preBlocks[Number(index)] ?? ""));
      return body ? `\n${body}\n` : "\n";
    })
    .trim();
}

/**
 * Normalise text for pasting: CRLF/CR to LF, non-breaking and zero-width
 * characters removed, trailing spaces trimmed per line, runs of blank lines
 * collapsed to one, and the result trimmed at both ends.
 */
export function normalizePlainText(input: string): string {
  const text = String(input ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(ZERO_WIDTH_RE, "")
    .replace(/\u00a0/g, " ")
    .replace(/\t+\n/g, "\n");
  const lines = text.split("\n").map((line) => line.replace(/[ \t]+$/, ""));
  const collapsed: string[] = [];
  for (const line of lines) {
    const blank = line.trim() === "";
    if (blank && collapsed.length > 0 && collapsed[collapsed.length - 1] === "") continue;
    collapsed.push(blank ? "" : line);
  }
  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === "") collapsed.pop();
  while (collapsed.length > 0 && collapsed[0] === "") collapsed.shift();
  return collapsed.join("\n");
}

export interface PlainTextSource {
  /** text/plain as the clipboard reports it. */
  text: string;
  /** text/html, when available. */
  html?: string | null;
}

/**
 * Clip the real HTML out of a Windows CF_HTML payload. Electron's
 * `clipboard.readHTML()` returns the CF_HTML flavour verbatim, which starts
 * with "Version:0.9 / StartHTML:… / EndFragment:…" before the markup; those
 * numbers would otherwise leak into the pasted text.
 */
export function extractHtmlFragment(raw: string): string {
  const text = String(raw ?? "");
  if (!text) return "";
  const start = text.indexOf("<!--StartFragment-->");
  const end = text.indexOf("<!--EndFragment-->");
  if (start >= 0 && end > start) return text.slice(start + "<!--StartFragment-->".length, end);
  if (start >= 0) return text.slice(start + "<!--StartFragment-->".length);
  if (/^(?:version|starthtml|endhtml|startfragment|endfragment|startselection|endselection)\s*:/i.test(text)) {
    const body = text.search(/<(!doctype|html|body|div|p|span|table|ul|ol|pre|br|meta|head)/i);
    return body >= 0 ? text.slice(body) : "";
  }
  return text;
}

/**
 * The text to paste. The HTML variant is preferred when it survives the
 * conversion with most of the text intact (it keeps list / table structure the
 * plain variant often loses); otherwise the plain text wins, so a stubbed or
 * partial HTML flavour can never swallow the content.
 */
export function plainTextFromClipboard(source: PlainTextSource): string {
  const plain = normalizePlainText(source.text ?? "");
  const html = source.html ? htmlToPlainText(extractHtmlFragment(source.html)) : "";
  if (!html) return plain;
  if (!plain) return html;
  const plainLength = plain.replace(/\s+/g, "").length;
  const htmlLength = html.replace(/\s+/g, "").length;
  return htmlLength >= Math.floor(plainLength * 0.5) ? html : plain;
}

/** Nothing to convert: empty or whitespace-only clipboard content. */
export function isBlankPlainText(text: string): boolean {
  const value = String(text ?? "");
  // A markup-only snippet ("<p></p>") counts as blank as well.
  const plain = /<\/?[a-z!]/i.test(value) ? htmlToPlainText(value) : normalizePlainText(value);
  return plain === "";
}
