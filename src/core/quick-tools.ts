import { randomInt, randomUUID } from "node:crypto";
import type { TextToolResult } from "./text-tools";

/**
 * Pure helpers behind the launcher's small "quick tools": colour, base
 * conversion, URL encoding, UUIDs, passwords and date arithmetic. Every entry
 * point returns a TextToolResult (or null when the input is not a match) so
 * text-tools.ts can wire them into the same pipeline as the older tools.
 */

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

const HEX_COLOR_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR_RE =
  /^rgba?\(\s*(\d{1,3}(?:\.\d+)?)\s*[, ]\s*(\d{1,3}(?:\.\d+)?)\s*[, ]\s*(\d{1,3}(?:\.\d+)?)\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i;
const HSL_COLOR_RE =
  /^hsla?\(\s*(-?\d{1,3}(?:\.\d+)?)(?:deg)?\s*[, ]\s*(\d{1,3}(?:\.\d+)?)%\s*[, ]\s*(\d{1,3}(?:\.\d+)?)%\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i;

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function parseHexColor(text: string): Rgb | null {
  const match = HEX_COLOR_RE.exec(text);
  if (!match) return null;
  let hex = match[1];
  if (hex.length === 3 || hex.length === 4) {
    // #abc / #abcd -> #aabbcc (alpha is dropped).
    hex = hex.slice(0, 3).split("").map((char) => char + char).join("");
  } else {
    // #aabbcc / #aabbccdd -> aabbcc.
    hex = hex.slice(0, 6);
  }
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}

function parseRgbColor(text: string): Rgb | null {
  const match = RGB_COLOR_RE.exec(text);
  if (!match) return null;
  const channels = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (channels.some((value) => !Number.isFinite(value) || value < 0 || value > 255)) {
    return null;
  }
  return { r: clampByte(channels[0]), g: clampByte(channels[1]), b: clampByte(channels[2]) };
}

function parseHslColor(text: string): Rgb | null {
  const match = HSL_COLOR_RE.exec(text);
  if (!match) return null;
  const hue = Number(match[1]);
  const saturation = Number(match[2]);
  const lightness = Number(match[3]);
  if (!Number.isFinite(hue) || !Number.isFinite(saturation) || !Number.isFinite(lightness)) {
    return null;
  }
  if (saturation < 0 || saturation > 100 || lightness < 0 || lightness > 100) return null;
  return hslToRgb(hue, saturation, lightness);
}

function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const h = (((hue % 360) + 360) % 360) / 360;
  const s = saturation / 100;
  const l = lightness / 100;
  if (s === 0) {
    const value = clampByte(l * 255);
    return { r: value, g: value, b: value };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (offset: number): number => {
    let t = offset;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return {
    r: clampByte(channel(h + 1 / 3) * 255),
    g: clampByte(channel(h) * 255),
    b: clampByte(channel(h - 1 / 3) * 255),
  };
}

function rgbToHsl(rgb: Rgb): { h: number; s: number; l: number } {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { h: 0, s: 0, l: l * 100 };
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h: number;
  if (max === r) {
    h = (g - b) / delta + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / delta + 2;
  } else {
    h = (r - g) / delta + 4;
  }
  return { h: (h * 60) % 360, s: s * 100, l: l * 100 };
}

function formatHex(rgb: Rgb): string {
  const part = (value: number): string => clampByte(value).toString(16).padStart(2, "0");
  return `#${part(rgb.r)}${part(rgb.g)}${part(rgb.b)}`;
}

function formatRgb(rgb: Rgb): string {
  return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
}

function formatHsl(rgb: Rgb): string {
  const hsl = rgbToHsl(rgb);
  // Rounding 359.6 would otherwise print hsl(360, …).
  const hue = Math.round(hsl.h) % 360;
  return `hsl(${hue}, ${Math.round(hsl.s)}%, ${Math.round(hsl.l)}%)`;
}

/**
 * Parse "#ff8800", "rgb(255,136,0)" or "hsl(32,100%,50%)" and show the other
 * two notations. Enter copies the format the input did not use (hex input
 * copies rgb, everything else copies hex).
 */
export function colorTool(text: string, score: number): TextToolResult | null {
  const value = text.trim();
  if (!value) return null;
  let rgb: Rgb | null = null;
  let source: "hex" | "rgb" | "hsl" = "hex";
  if ((rgb = parseHexColor(value))) {
    source = "hex";
  } else if ((rgb = parseRgbColor(value))) {
    source = "rgb";
  } else if ((rgb = parseHslColor(value))) {
    source = "hsl";
  }
  if (!rgb) return null;
  const hex = formatHex(rgb);
  const rgbText = formatRgb(rgb);
  const hslText = formatHsl(rgb);
  let title: string;
  let parts: string[];
  if (source === "hex") {
    title = rgbText;
    parts = [`HEX ${hex}`, `HSL ${hslText}`];
  } else {
    title = hex;
    parts = [`RGB ${rgbText}`, `HSL ${hslText}`];
  }
  return {
    action: "copy",
    title,
    subtitle: `颜色 · ${parts.join(" · ")} · Enter 复制`,
    payload: title,
    score,
  };
}

// ---------------------------------------------------------------------------
// Base conversion
// ---------------------------------------------------------------------------

type BaseName = "hex" | "dec" | "bin" | "oct";

const BASE_ALIASES: Record<string, BaseName> = {
  hex: "hex",
  hexadecimal: "hex",
  "16进制": "hex",
  "十六进制": "hex",
  dec: "dec",
  decimal: "dec",
  "10进制": "dec",
  "十进制": "dec",
  bin: "bin",
  binary: "bin",
  "2进制": "bin",
  "二进制": "bin",
  oct: "oct",
  octal: "oct",
  "8进制": "oct",
  "八进制": "oct",
};

const BASE_LABELS: Record<BaseName, string> = {
  hex: "HEX",
  dec: "DEC",
  bin: "BIN",
  oct: "OCT",
};

const BASE_RADIX: Record<BaseName, number> = { hex: 16, dec: 10, bin: 2, oct: 8 };

/** Base word for a target/source token, or null when it is not one. */
function baseNameOf(token: string): BaseName | null {
  return BASE_ALIASES[token.trim().toLowerCase()] ?? null;
}

function parseDigits(digits: string, radix: number): bigint | null {
  if (!digits.length || digits.length > 64) return null;
  let value = 0n;
  const step = BigInt(radix);
  for (const char of digits) {
    const digit = Number.parseInt(char, 36);
    if (!Number.isInteger(digit) || digit < 0 || digit >= radix) return null;
    value = value * step + BigInt(digit);
  }
  return value;
}

export interface ParsedLiteral {
  value: bigint;
  base: BaseName;
}

/**
 * Parse a numeric literal: 0x/0b/0o prefixed forms, plain decimals, and bare
 * hex (only when it contains a-f so "255" stays decimal).
 */
export function parseLiteral(raw: string): ParsedLiteral | null {
  const text = raw.trim();
  if (!text) return null;
  const negative = text.startsWith("-");
  const body = /^[+-]/.test(text) ? text.slice(1) : text;
  if (!body) return null;
  let base: BaseName;
  let digits: string;
  if (/^0[xX]/.test(body)) {
    base = "hex";
    digits = body.slice(2);
  } else if (/^0[bB]/.test(body)) {
    base = "bin";
    digits = body.slice(2);
  } else if (/^0[oO]/.test(body)) {
    base = "oct";
    digits = body.slice(2);
  } else if (/^\d+$/.test(body)) {
    base = "dec";
    digits = body;
  } else if (/^[0-9a-fA-F]+$/.test(body)) {
    // Bare hex only when letters are present ("ff"), otherwise decimal wins.
    base = "hex";
    digits = body;
  } else {
    return null;
  }
  const value = parseDigits(digits, BASE_RADIX[base]);
  if (value === null) return null;
  return { value: negative ? -value : value, base };
}

function formatBase(value: bigint, base: BaseName): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const prefix = base === "hex" ? "0x" : base === "bin" ? "0b" : base === "oct" ? "0o" : "";
  let digits = absolute.toString(BASE_RADIX[base]);
  if (base === "hex") digits = digits.toUpperCase();
  return `${negative ? "-" : ""}${prefix}${digits}`;
}

function baseResult(
  value: bigint,
  highlighted: BaseName,
  score: number,
): TextToolResult {
  const title = formatBase(value, highlighted);
  const others = (["hex", "dec", "bin", "oct"] as BaseName[])
    .filter((base) => base !== highlighted)
    .map((base) => `${BASE_LABELS[base]} ${formatBase(value, base)}`);
  return {
    action: "copy",
    title,
    subtitle: `进制 · ${others.join(" · ")} · Enter 复制`,
    payload: title,
    score,
  };
}

/**
 * Auto-detected literal ("0x1F", "0b1010", "0o17"): show the decimal value and
 * list every other base.
 */
export function baseLiteralTool(text: string, score: number): TextToolResult | null {
  const value = text.trim();
  if (!/^[+-]?0[xXbBoO]/.test(value)) return null;
  const parsed = parseLiteral(value);
  if (!parsed || parsed.base === "dec") return null;
  return baseResult(parsed.value, "dec", score);
}

/** Target-base words accepted after "<value> to …" or "<value> …". */
const BASE_WORDS = "hex|hexadecimal|dec|decimal|bin|binary|oct|octal|16进制|十六进制|10进制|十进制|2进制|二进制|8进制|八进制";

/** Explicit "<value> to <base>" / "<value> <base>" forms. */
export function baseConversionTool(text: string, score: number): TextToolResult | null {
  const value = text.trim();
  if (!value) return null;
  const trailing =
    new RegExp(`^(\\S+)\\s*(?:to|in|as|转|→|->|=)\\s*(${BASE_WORDS})$`, "i").exec(value) ??
    new RegExp(`^(\\S+)\\s+(${BASE_WORDS})$`, "i").exec(value);
  if (!trailing) return null;
  return convertToBase(trailing[1], trailing[2], score);
}

/** "<base> <value>" prefix form, e.g. "hex 255". */
export function basePrefixTool(prefix: BaseName, rest: string, score: number): TextToolResult | null {
  const value = rest.trim();
  if (!value) return null;
  return convertToBase(value, prefix, score);
}

function convertToBase(source: string, targetToken: string, score: number): TextToolResult | null {
  const target = baseNameOf(targetToken);
  if (!target) return null;
  const parsed = parseLiteral(source);
  if (!parsed) return null;
  return baseResult(parsed.value, target, score);
}

// ---------------------------------------------------------------------------
// URL encoding
// ---------------------------------------------------------------------------

export type UrlMode = "auto" | "encode" | "decode";

function decodeUrl(value: string): TextToolResult | { error: string } {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded === value) return { error: "无需解码" };
    return {
      action: "copy",
      title: decoded,
      subtitle: "URL 解码 · Enter 复制",
      payload: decoded,
      score: 1600,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** "url ..." / "urlencode ..." / "urldecode ..."; auto picks the direction. */
export function urlTool(mode: UrlMode, text: string, score: number): TextToolResult | null {
  const value = text.trim();
  if (!value) return null;
  if (mode === "encode") return encodeUrl(value, score);
  if (mode === "decode") {
    const decoded = decodeUrl(value);
    if ("error" in decoded) {
      return {
        action: "info",
        title: "URL 解码失败",
        subtitle: decoded.error === "无需解码" ? "已经是纯文本" : decoded.error,
        payload: "",
        score,
      };
    }
    return { ...decoded, score };
  }
  // auto: percent escapes mean the user pasted encoded text.
  if (/%[0-9A-Fa-f]{2}/.test(value)) {
    const decoded = decodeUrl(value);
    if ("error" in decoded) {
      return {
        action: "info",
        title: "URL 解码失败",
        subtitle: decoded.error,
        payload: "",
        score,
      };
    }
    return { ...decoded, score };
  }
  return encodeUrl(value, score);
}

function encodeUrl(value: string, score: number): TextToolResult {
  const encoded = encodeURIComponent(value);
  return {
    action: "copy",
    title: encoded,
    subtitle: "URL 编码 · Enter 复制",
    payload: encoded,
    score,
  };
}

/** A bare run of percent escapes (e.g. "%E4%BD%A0%E5%A5%BD") decodes itself. */
export function encodedUrlTool(text: string): TextToolResult | null {
  const value = text.trim();
  if (!/^(?:%[0-9A-Fa-f]{2}){2,}$/.test(value)) return null;
  const decoded = decodeUrl(value);
  if ("error" in decoded) return null;
  return { ...decoded, score: 1500 };
}

// ---------------------------------------------------------------------------
// UUID
// ---------------------------------------------------------------------------

/** "uuid" makes one v4 id; "uuid 5" makes five (1-50). */
export function uuidTool(rest: string, score: number): TextToolResult | null {
  const value = rest.trim();
  let count = 1;
  if (value) {
    if (!/^\d{1,2}$/.test(value)) return null;
    count = Number(value);
    if (count < 1 || count > 50) return null;
  }
  const list = Array.from({ length: count }, () => randomUUID());
  return {
    action: "copy",
    title: list[0],
    subtitle:
      count === 1
        ? "UUID v4 · Enter 复制"
        : `UUID v4 · ${count} 个 · Enter 复制全部`,
    payload: list.join("\n"),
    score,
  };
}

// ---------------------------------------------------------------------------
// Password
// ---------------------------------------------------------------------------

// Ambiguous glyphs (l/I/o/O/0/1) are left out so passwords survive being read
// aloud or retyped from a screenshot.
const PASSWORD_SETS = [
  "abcdefghijkmnpqrstuvwxyz",
  "ABCDEFGHJKLMNPQRSTUVWXYZ",
  "23456789",
  "!@#$%^&*-_=+?",
];

function randomChar(set: string): string {
  return set[randomInt(set.length)];
}

function shuffle(chars: string[]): string[] {
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    const temporary = chars[index];
    chars[index] = chars[swap];
    chars[swap] = temporary;
  }
  return chars;
}

/** "pwd 16" / "密码 16": crypto-random password with every character class. */
export function passwordTool(rest: string, score: number): TextToolResult | null {
  const value = rest.trim();
  let length = 16;
  if (value) {
    if (!/^\d{1,3}$/.test(value)) return null;
    length = Number(value);
    if (length < 4 || length > 128) return null;
  }
  const pool = PASSWORD_SETS.join("");
  const chars = PASSWORD_SETS.map((set) => randomChar(set));
  while (chars.length < length) chars.push(randomChar(pool));
  const password = shuffle(chars.slice(0, length)).join("");
  return {
    action: "copy",
    title: password,
    subtitle: `随机密码 · ${length} 位 · 大小写/数字/符号 · Enter 复制`,
    payload: password,
    score,
  };
}

// ---------------------------------------------------------------------------
// Date arithmetic
// ---------------------------------------------------------------------------

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function formatYmd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Strict "YYYY-MM-DD" parser (rejects 2026-02-30). */
export function parseYmd(text: string): Date | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

function addDays(date: Date, days: number): Date {
  const next = startOfDay(date);
  next.setDate(next.getDate() + days);
  return next;
}

function addMonths(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return target;
}

function dayNumber(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
}

/** Monday-based weekday index: Mon=0 … Sun=6. */
function mondayIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
}

/** Workdays (Mon-Fri) in [from, to], both ends included. */
export function countWorkdays(from: Date, to: Date): number {
  const total = dayNumber(to) - dayNumber(from) + 1;
  if (total <= 0) return 0;
  const fullWeeks = Math.floor(total / 7);
  let count = fullWeeks * 5;
  for (let index = 0; index < total % 7; index += 1) {
    if ((mondayIndex(from) + index) % 7 < 5) count += 1;
  }
  return count;
}

type OffsetKind = "day" | "week" | "month" | "year";

function offsetKind(unit: string | undefined): OffsetKind {
  if (!unit) return "day";
  const lower = unit.toLowerCase();
  if (/^(周|星期|w|week|weeks)$/.test(lower)) return "week";
  if (/^(个月|月|month|months|mo)$/.test(lower)) return "month";
  if (/^(年|y|year|years|yr)$/.test(lower)) return "year";
  return "day";
}

function applyOffset(date: Date, amount: number, unit: string | undefined): Date {
  switch (offsetKind(unit)) {
    case "week":
      return addDays(date, amount * 7);
    case "month":
      return addMonths(date, amount);
    case "year":
      return addMonths(date, amount * 12);
    default:
      return addDays(date, amount);
  }
}

function resolveBaseDate(token: string, now: Date): Date | null {
  const lower = token.trim().toLowerCase();
  if (/^(今天|今日|现在|today|now)$/.test(lower)) return startOfDay(now);
  if (/^(明天|明日|tomorrow)$/.test(lower)) return addDays(now, 1);
  if (/^(昨天|昨日|yesterday)$/.test(lower)) return addDays(now, -1);
  return parseYmd(token);
}

const DATE_OFFSET_RE = /^(.+?)\s*([+-])\s*(\d+)\s*(天|日|d|day|days|周|星期|w|week|weeks|个月|月|month|months|年|y|year|years)?$/i;
const DATE_RANGE_RE = /^(\S+)\s*(?:到|至|~|—|->|→|to)\s*(\S+)$/i;
const WEEKDAY_RE = /^(本周|这周|下周|上周|本星期|这星期|下星期|上星期)([一二三四五六日天])$/;
/** Date words that resolve on their own, without an offset or range. */
const BARE_DATE_RE = /^(今天|今日|明天|明日|昨天|昨日)$/;

function dateAddResult(date: Date, label: string, score: number): TextToolResult {
  const text = formatYmd(date);
  return {
    action: "copy",
    title: text,
    subtitle: `日期 · ${label} · ${WEEKDAY_LABELS[date.getDay()]} · Enter 复制`,
    payload: text,
    score,
  };
}

function dateRangeResult(
  first: Date,
  second: Date,
  left: string,
  right: string,
  score: number,
): TextToolResult {
  const ordered = dayNumber(first) <= dayNumber(second);
  const from = ordered ? first : second;
  const to = ordered ? second : first;
  const days = dayNumber(to) - dayNumber(from);
  const workdays = countWorkdays(from, to);
  const weeks = Math.floor(days / 7);
  const rest = days % 7;
  const weekText = rest ? `${weeks} 周 ${rest} 天` : `${weeks} 周`;
  return {
    action: "copy",
    title: `${days} 天`,
    subtitle: `日期 · ${left} → ${right} · 工作日 ${workdays} 天 · ${weekText}`,
    payload: `${days} 天 · ${workdays} 个工作日`,
    score,
  };
}

/**
 * Date helpers: "今天+30天", "2026-01-01+90d", "2026-01-01 到 2026-12-31",
 * "下周五", and the bare 今天/明天/昨天 words.
 */
export function dateTool(text: string, now: Date, score: number): TextToolResult | null {
  const value = text.trim();
  if (!value) return null;

  const range = DATE_RANGE_RE.exec(value.replace(/^从\s*/, ""));
  if (range) {
    const first = resolveBaseDate(range[1], now);
    const second = resolveBaseDate(range[2], now);
    if (!first || !second) return null;
    return dateRangeResult(first, second, range[1], range[2], score);
  }

  const weekday = WEEKDAY_RE.exec(value);
  if (weekday) {
    const shift = weekday[1].startsWith("下") ? 1 : weekday[1].startsWith("上") ? -1 : 0;
    const targets: Record<string, number> = {
      一: 0,
      二: 1,
      三: 2,
      四: 3,
      五: 4,
      六: 5,
      日: 6,
      天: 6,
    };
    const target = targets[weekday[2]];
    if (target === undefined) return null;
    const date = addDays(startOfDay(now), target - mondayIndex(now) + shift * 7);
    return dateAddResult(date, value, score);
  }

  const offset = DATE_OFFSET_RE.exec(value);
  if (offset) {
    const base = resolveBaseDate(offset[1], now);
    if (!base) return null;
    const amount = Number(offset[3]) * (offset[2] === "-" ? -1 : 1);
    if (!Number.isFinite(amount) || Math.abs(amount) > 100_000) return null;
    return dateAddResult(applyOffset(base, amount, offset[4]), value, score);
  }

  if (!BARE_DATE_RE.test(value)) return null;
  const bare = resolveBaseDate(value, now);
  if (bare) return dateAddResult(bare, value, score);
  return null;
}
