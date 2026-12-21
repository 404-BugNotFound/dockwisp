/** Window after a copy during which the launcher offers actions for it. */
export const CLIPBOARD_CANDIDATE_WINDOW_MS = 10_000;

export type ClipboardCandidateType =
  | "json-format"
  | "url-open"
  | "url-qr"
  | "path-open"
  | "path-reveal";

export interface ClipboardCandidate {
  type: ClipboardCandidateType;
  title: string;
  subtitle: string;
  /** Text the action works on (formatted JSON, URL, path). */
  value: string;
}

const URL_PATTERN = /^(?:https?:\/\/|www\.)[^\s<>"']+$/i;
const WINDOWS_PATH_PATTERN = /^(?:[a-z]:\\|\\\\[^\\\s]+\\)[^<>"|?*\r\n]*$/i;

function shorten(text: string, limit = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

/** Strips one pair of surrounding quotes, as Explorer's "复制为路径" adds them. */
function unquote(text: string): string {
  return /^".*"$/.test(text) ? text.slice(1, -1) : text;
}

export function normalizeUrl(text: string): string {
  return /^www\./i.test(text) ? `https://${text}` : text;
}

/**
 * Actions worth offering for a freshly copied piece of content. `pathExists`
 * keeps path suggestions to real files; it is injected so the rules stay pure.
 * Returns nothing for plain text that matches no rule.
 */
export function clipboardCandidates(
  content: { kind: "text"; text: string } | { kind: "files"; files: string[] },
  pathExists: (path: string) => boolean = () => true,
): ClipboardCandidate[] {
  if (content.kind === "files") {
    const first = content.files[0];
    if (!first) return [];
    const more = content.files.length > 1 ? ` 等 ${content.files.length} 个` : "";
    return [
      { type: "path-open", title: `打开刚复制的文件${more}`, subtitle: first, value: first },
      { type: "path-reveal", title: "在资源管理器中显示", subtitle: first, value: first },
    ];
  }
  const text = content.text.trim();
  if (!text) return [];
  if (/^[[{]/.test(text)) {
    try {
      const formatted = JSON.stringify(JSON.parse(text), null, 2);
      if (formatted !== text) {
        return [
          {
            type: "json-format",
            title: "格式化刚复制的 JSON",
            subtitle: `回车复制格式化结果 · ${shorten(text)}`,
            value: formatted,
          },
        ];
      }
      return [];
    } catch {
      // Not JSON; fall through to the other rules.
    }
  }
  if (!/[\r\n]/.test(text) && URL_PATTERN.test(text)) {
    const url = normalizeUrl(text);
    return [
      { type: "url-open", title: "打开刚复制的链接", subtitle: shorten(url, 80), value: url },
      { type: "url-qr", title: "生成二维码", subtitle: shorten(url, 80), value: url },
    ];
  }
  const path = unquote(text);
  if (!/[\r\n]/.test(path) && WINDOWS_PATH_PATTERN.test(path) && pathExists(path)) {
    return [
      { type: "path-open", title: "打开刚复制的路径", subtitle: path, value: path },
      { type: "path-reveal", title: "在资源管理器中显示", subtitle: path, value: path },
    ];
  }
  return [];
}
