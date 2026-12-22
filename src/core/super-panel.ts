/**
 * Action matching for the super panel (Ctrl+Alt+Space). Given what the user
 * had selected (text, a link or Explorer files) it lists the actions worth
 * offering, with every computed result (encoded text, formatted JSON, the
 * calculator answer, the search URL) already filled in, so main only has to
 * carry the chosen action out. Pure: the filesystem check is injected.
 */
import { convertUnits, evaluateExpression } from "./calculator";
import { normalizeUrl } from "./clipboard-candidates";
import { compressFormatFor } from "./file-actions";
import { extensionOf, isConvertibleFile } from "./file-convert";
import { normalizePlainText } from "./plain-text";
import { buildShortcutUrl, type WebShortcut } from "./web-shortcuts";

export type SelectionContent =
  | { kind: "text"; text: string }
  | { kind: "files"; files: string[] };

export type SuperPanelSubject = "text" | "link" | "files";

export type SuperActionType =
  // text
  | "calc"
  | "json-format"
  | "translate"
  | "copy-plain"
  | "url-encode"
  | "url-decode"
  | "qrcode"
  | "web-search"
  // link
  | "open-url"
  | "copy"
  // files
  | "open-file"
  | "reveal"
  | "copy-path"
  | "hash"
  | "image-compress"
  | "convert";

export interface SuperAction {
  /** Unique within one panel; main looks the action up by it. */
  id: string;
  type: SuperActionType;
  title: string;
  subtitle: string;
  /** Text the action works on or produces (copied text, URL, QR text…). */
  value: string;
  /** File actions: the files it applies to. */
  files?: string[];
}

export interface SuperPanelModel {
  subject: SuperPanelSubject;
  /** Short label for the panel header. */
  label: string;
  /** One-line preview of the selection. */
  preview: string;
  actions: SuperAction[];
}

/** Longest selection the text actions work on (the QR tool caps at 4000 too). */
export const SUPER_PANEL_TEXT_LIMIT = 100_000;
/** Default and supported range for holding the right button to open the panel. */
export const RIGHT_LONG_PRESS_MS = 2_000;
export const RIGHT_LONG_PRESS_MIN_MS = 1_000;
export const RIGHT_LONG_PRESS_MAX_MS = 5_000;

/** Threshold sent to the native hook; 0 means it never holds the right button. */
export function rightLongPressThreshold(enabled: boolean, milliseconds = RIGHT_LONG_PRESS_MS): number {
  if (!enabled) return 0;
  return Math.min(
    RIGHT_LONG_PRESS_MAX_MS,
    Math.max(RIGHT_LONG_PRESS_MIN_MS, Math.round(milliseconds)),
  );
}
const QR_LIMIT = 2_000;
const CALC_LIMIT = 200;

const URL_PATTERN = /^(?:https?:\/\/|www\.)[^\s<>"']+$/i;
const WINDOWS_PATH_PATTERN = /^(?:[a-z]:\\|\\\\[^\\\s]+\\)[^<>"|?*\r\n]*$/i;

function shorten(text: string, limit = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

function baseName(file: string): string {
  const trimmed = file.replace(/[\\/]+$/, "");
  return trimmed.slice(trimmed.replace(/\\/g, "/").lastIndexOf("/") + 1) || trimmed;
}

/** The URL when the whole selection is one link, otherwise null. */
export function linkFromText(text: string): string | null {
  const value = text.trim();
  if (!value || /\s/.test(value) || !URL_PATTERN.test(value)) return null;
  return normalizeUrl(value);
}

/** Formatted JSON for an object / array selection that is valid JSON. */
export function formatJsonSelection(text: string): string | null {
  const value = text.trim();
  if (!/^[[{]/.test(value)) return null;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return null;
  }
}

/** The calculator / unit conversion answer for a short expression ("3*4=" too). */
export function calcResult(text: string): string | null {
  const value = text.trim().replace(/\s*=\s*$/, "");
  if (!value || value.length > CALC_LIMIT || /[\r\n]/.test(value)) return null;
  const math = evaluateExpression(value);
  if (math) return math.display;
  const units = convertUnits(value);
  return units ? units.display : null;
}

/** decodeURIComponent for text that has percent escapes; null when nothing changes or it is malformed. */
export function urlDecoded(text: string): string | null {
  if (!/%[0-9a-f]{2}/i.test(text) && !/\+/.test(text)) return null;
  try {
    const decoded = decodeURIComponent(text.replace(/\+/g, "%20"));
    return decoded !== text ? decoded : null;
  } catch {
    return null;
  }
}

function fileActions(files: string[]): SuperAction[] {
  const first = files[0];
  const many = files.length > 1;
  const names = many ? `${baseName(first)} 等 ${files.length} 个` : baseName(first);
  const actions: SuperAction[] = [
    {
      id: "open-file",
      type: "open-file",
      title: many ? `打开 ${files.length} 个文件` : "打开",
      subtitle: names,
      value: first,
      files,
    },
    { id: "reveal", type: "reveal", title: "打开所在文件夹", subtitle: first, value: first, files: [first] },
    {
      id: "copy-path",
      type: "copy-path",
      title: many ? "复制路径（每行一个）" : "复制路径",
      subtitle: shorten(files.join("  "), 80),
      value: files.join("\r\n"),
      files,
    },
    { id: "hash", type: "hash", title: "计算哈希", subtitle: "MD5 / SHA1 / SHA256", value: first, files },
  ];
  const images = files.filter((file) => compressFormatFor(extensionOf(file)) !== null);
  if (images.length > 0) {
    actions.push({
      id: "image-compress",
      type: "image-compress",
      title: images.length > 1 ? `压缩 ${images.length} 张图片` : "压缩图片",
      subtitle: "JPG / PNG / WebP / AVIF，可同时缩放",
      value: images[0],
      files: images,
    });
  }
  const convertible = files.filter(isConvertibleFile);
  if (convertible.length > 0) {
    actions.push({
      id: "convert",
      type: "convert",
      title: "文件转换",
      subtitle: convertible.length > 1 ? `${convertible.length} 个文件` : baseName(convertible[0]),
      value: convertible[0],
      files: convertible,
    });
  }
  return actions;
}

function linkActions(url: string): SuperAction[] {
  const actions: SuperAction[] = [];
  if (/^https?:\/\//i.test(url)) {
    actions.push({ id: "open-url", type: "open-url", title: "打开链接", subtitle: shorten(url, 80), value: url });
  }
  if (url.length <= QR_LIMIT) {
    actions.push({ id: "qrcode", type: "qrcode", title: "生成二维码", subtitle: shorten(url, 80), value: url });
  }
  actions.push({ id: "copy", type: "copy", title: "复制链接", subtitle: shorten(url, 80), value: url });
  const decoded = urlDecoded(url);
  if (decoded) {
    actions.push({ id: "url-decode", type: "url-decode", title: "URL 解码并复制", subtitle: shorten(decoded, 80), value: decoded });
  }
  return actions;
}

function textActions(text: string, shortcuts: WebShortcut[]): SuperAction[] {
  const actions: SuperAction[] = [];
  const calc = calcResult(text);
  if (calc !== null) {
    actions.push({ id: "calc", type: "calc", title: `= ${calc}`, subtitle: "计算结果 · 回车复制", value: calc });
  }
  const json = formatJsonSelection(text);
  if (json !== null) {
    actions.push({ id: "json-format", type: "json-format", title: "JSON 格式化并复制", subtitle: shorten(text), value: json });
  }
  actions.push({ id: "translate", type: "translate", title: "翻译", subtitle: shorten(text), value: text });
  const plain = normalizePlainText(text);
  actions.push({ id: "copy-plain", type: "copy-plain", title: "复制为纯文本", subtitle: shorten(plain), value: plain });
  if (text.length <= QR_LIMIT) {
    actions.push({ id: "qrcode", type: "qrcode", title: "生成二维码", subtitle: shorten(text), value: text });
  }
  const encoded = encodeURIComponent(text);
  if (encoded !== text) {
    actions.push({ id: "url-encode", type: "url-encode", title: "URL 编码并复制", subtitle: shorten(encoded), value: encoded });
  }
  const decoded = urlDecoded(text);
  if (decoded) {
    actions.push({ id: "url-decode", type: "url-decode", title: "URL 解码并复制", subtitle: shorten(decoded), value: decoded });
  }
  const terms = text.replace(/\s+/g, " ").trim().slice(0, 500);
  for (const shortcut of shortcuts) {
    if (!/\{query\}/i.test(shortcut.url)) continue;
    actions.push({
      id: `web-search:${shortcut.id}`,
      type: "web-search",
      title: `用 ${shortcut.title} 搜索`,
      subtitle: `${shortcut.keyword} · ${shorten(terms, 50)}`,
      value: buildShortcutUrl(shortcut, terms),
    });
  }
  return actions;
}

/**
 * The panel for a selection; null when there is nothing to act on. A selected
 * text that is one existing Windows path is handled like a selected file.
 */
export function superPanelModel(
  content: SelectionContent,
  options: { webShortcuts?: WebShortcut[]; pathExists?: (path: string) => boolean } = {},
): SuperPanelModel | null {
  const pathExists = options.pathExists ?? (() => false);
  if (content.kind === "files") {
    const files = content.files.filter((file) => typeof file === "string" && file.trim());
    if (files.length === 0) return null;
    return {
      subject: "files",
      label: files.length > 1 ? `${files.length} 个文件` : "文件",
      preview: files.length > 1 ? `${baseName(files[0])} 等 ${files.length} 个` : files[0],
      actions: fileActions(files),
    };
  }
  const text = content.text.slice(0, SUPER_PANEL_TEXT_LIMIT);
  const trimmed = text.trim();
  if (!trimmed) return null;
  const link = linkFromText(trimmed);
  if (link) return { subject: "link", label: "链接", preview: shorten(link, 80), actions: linkActions(link) };
  const unquoted = /^".*"$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
  if (!/[\r\n]/.test(unquoted) && WINDOWS_PATH_PATTERN.test(unquoted) && pathExists(unquoted)) {
    return { subject: "files", label: "路径", preview: unquoted, actions: fileActions([unquoted]) };
  }
  return {
    subject: "text",
    label: `文字 · ${trimmed.length} 字`,
    preview: shorten(trimmed, 80),
    actions: textActions(trimmed, options.webShortcuts ?? []),
  };
}
