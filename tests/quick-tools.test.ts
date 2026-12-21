import assert from "node:assert/strict";
import test from "node:test";
import {
  countWorkdays,
  formatYmd,
  parseLiteral,
  parseYmd,
} from "../src/core/quick-tools";
import { resolveTextTool } from "../src/core/text-tools";

// Fixed reference date: 2026-12-21 is a Monday.
const NOW = new Date(2026, 11, 21, 10, 30, 0);

// --- Colour ---------------------------------------------------------------

test("converts hex to rgb and hsl", () => {
  const result = resolveTextTool("#ff8800", NOW);
  assert.equal(result?.action, "copy");
  assert.equal(result?.payload, "rgb(255, 136, 0)");
  assert.match(result?.subtitle ?? "", /HEX #ff8800/);
  assert.match(result?.subtitle ?? "", /HSL hsl\(32, 100%, 50%\)/);
});

test("converts rgb and hsl back to hex", () => {
  const fromRgb = resolveTextTool("rgb(255,136,0)", NOW);
  assert.equal(fromRgb?.payload, "#ff8800");
  assert.match(fromRgb?.subtitle ?? "", /RGB rgb\(255, 136, 0\)/);
  const fromHsl = resolveTextTool("hsl(32, 100%, 50%)", NOW);
  assert.equal(fromHsl?.payload, "#ff8800");
});

test("expands shorthand hex and ignores alpha", () => {
  assert.equal(resolveTextTool("#abc", NOW)?.payload, "rgb(170, 187, 204)");
  assert.equal(resolveTextTool("#aabbccdd", NOW)?.payload, "rgb(170, 187, 204)");
  assert.equal(resolveTextTool("#ffffff", NOW)?.payload, "rgb(255, 255, 255)");
  assert.equal(resolveTextTool("#000000", NOW)?.payload, "rgb(0, 0, 0)");
});

test("rejects out-of-range colour channels", () => {
  assert.equal(resolveTextTool("rgb(300,0,0)", NOW), null);
  assert.equal(resolveTextTool("#gggggg", NOW), null);
});

test("accepts uppercase and rgba colour input", () => {
  assert.equal(resolveTextTool("#FF8800", NOW)?.payload, "rgb(255, 136, 0)");
  assert.equal(resolveTextTool("RGB(10, 20, 30)", NOW)?.payload, "#0a141e");
  // The alpha channel is parsed but not carried into the outputs.
  assert.equal(resolveTextTool("rgba(10,20,30,0.5)", NOW)?.payload, "#0a141e");
  // A hue that rounds to 360 is printed as 0.
  assert.match(resolveTextTool("hsl(359.6, 100%, 50%)", NOW)?.subtitle ?? "", /hsl\(0,/);
});

// --- Base conversion ------------------------------------------------------

test("auto-detects 0x/0b/0o literals and shows decimal", () => {
  assert.equal(resolveTextTool("0x1F", NOW)?.payload, "31");
  assert.equal(resolveTextTool("0b1010", NOW)?.payload, "10");
  assert.equal(resolveTextTool("0o17", NOW)?.payload, "15");
  assert.match(resolveTextTool("0x1F", NOW)?.subtitle ?? "", /BIN 0b11111/);
});

test("converts with an explicit target base", () => {
  assert.equal(resolveTextTool("255 to hex", NOW)?.payload, "0xFF");
  assert.equal(resolveTextTool("255 hex", NOW)?.payload, "0xFF");
  assert.equal(resolveTextTool("ff to dec", NOW)?.payload, "255");
  assert.equal(resolveTextTool("0x1f in binary", NOW)?.payload, "0b11111");
  assert.equal(resolveTextTool("octal 8", NOW)?.payload, "0o10");
  // Chinese base words work in both positions.
  assert.equal(resolveTextTool("255 转 十六进制", NOW)?.payload, "0xFF");
  assert.equal(resolveTextTool("二进制 10", NOW)?.payload, "0b1010");
});

test("converts with a base prefix", () => {
  assert.equal(resolveTextTool("hex 255", NOW)?.payload, "0xFF");
  assert.equal(resolveTextTool("bin 10", NOW)?.payload, "0b1010");
  assert.equal(resolveTextTool("dec ff", NOW)?.payload, "255");
  assert.equal(resolveTextTool("oct 16", NOW)?.payload, "0o20");
});

test("explicit base form is preferred over auto-detection", () => {
  const result = resolveTextTool("0xff to oct", NOW);
  assert.equal(result?.payload, "0o377");
  assert.equal(result?.score, 1600);
});

test("base parsing keeps plain decimals decimal and rejects junk", () => {
  assert.deepEqual(parseLiteral("255"), { value: 255n, base: "dec" });
  assert.equal(parseLiteral("ff")?.base, "hex");
  assert.equal(parseLiteral("-0x10")?.value, -16n);
  assert.equal(parseLiteral("0x zz"), null);
  assert.equal(resolveTextTool("dec km", NOW), null);
  // "<number> <unknown word>" must not become a base conversion.
  assert.equal(resolveTextTool("255 apples", NOW), null);
});

test("does not hijack unit and currency conversions", () => {
  // Handled earlier by convertUnits in the main process; must stay null here.
  assert.equal(resolveTextTool("10 km mi", NOW), null);
  assert.equal(resolveTextTool("10 km to mi", NOW), null);
  assert.equal(resolveTextTool("100 usd cny", NOW), null);
  assert.equal(resolveTextTool("100 usd to cny", NOW), null);
});

// --- URL encode / decode --------------------------------------------------

test("encodes and decodes urls with explicit prefixes", () => {
  assert.equal(resolveTextTool("urlencode a b&c", NOW)?.payload, "a%20b%26c");
  assert.equal(resolveTextTool("urldecode %E4%BD%A0%E5%A5%BD", NOW)?.payload, "你好");
  assert.equal(resolveTextTool("url 你好 world", NOW)?.payload, "%E4%BD%A0%E5%A5%BD%20world");
});

test("url auto-detects encoded text and decodes it", () => {
  assert.equal(resolveTextTool("url %E4%BD%A0%E5%A5%BD", NOW)?.payload, "你好");
  // A bare run of escapes decodes without any prefix.
  assert.equal(resolveTextTool("%E4%BD%A0%E5%A5%BD", NOW)?.payload, "你好");
  assert.equal(resolveTextTool("%E4%BD%A0%E5%A5%BD", NOW)?.score, 1500);
  // A "+" is a literal plus for encodeURIComponent, not a space.
  assert.equal(resolveTextTool("url a+b", NOW)?.payload, "a%2Bb");
});

test("reports malformed percent escapes instead of echoing them", () => {
  const broken = resolveTextTool("urldecode %E4%BD", NOW);
  assert.equal(broken?.action, "info");
  assert.equal(broken?.title, "URL 解码失败");
  const plain = resolveTextTool("urldecode hello", NOW);
  assert.equal(plain?.action, "info");
});

// --- UUID -----------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("generates a single v4 uuid", () => {
  const result = resolveTextTool("uuid", NOW);
  assert.equal(result?.action, "copy");
  assert.match(result?.title ?? "", UUID_RE);
  assert.equal(result?.payload, result?.title);
});

test("generates several uuids with a count", () => {
  const result = resolveTextTool("uuid 5", NOW);
  const lines = (result?.payload ?? "").split("\n");
  assert.equal(lines.length, 5);
  for (const line of lines) assert.match(line, UUID_RE);
  assert.equal(new Set(lines).size, 5);
  assert.equal(result?.title, lines[0]);
});

test("rejects impossible uuid counts", () => {
  assert.equal(resolveTextTool("uuid 0", NOW), null);
  assert.equal(resolveTextTool("uuid 51", NOW), null);
  assert.equal(resolveTextTool("uuid abc", NOW), null);
});

// --- Password -------------------------------------------------------------

const SYMBOLS = /[!@#$%^&*\-_=+?]/;

test("generates a 16 character password by default", () => {
  const result = resolveTextTool("pwd", NOW);
  assert.equal(result?.action, "copy");
  const password = result?.payload ?? "";
  assert.equal(password.length, 16);
  assert.match(password, /[a-z]/);
  assert.match(password, /[A-Z]/);
  assert.match(password, /[0-9]/);
  assert.match(password, SYMBOLS);
  assert.doesNotMatch(password, /[lIoO01]/);
  assert.match(result?.subtitle ?? "", /16 位/);
});

test("honours a requested password length and the 密码 alias", () => {
  assert.equal(resolveTextTool("pwd 24", NOW)?.payload.length, 24);
  assert.equal(resolveTextTool("密码 8", NOW)?.payload.length, 8);
  assert.equal(resolveTextTool("pwd 4", NOW)?.payload.length, 4);
  // A bare "密码" is an app-search word, not a password request.
  assert.equal(resolveTextTool("密码", NOW), null);
});

test("passwords use distinct randomness and reject bad lengths", () => {
  const first = resolveTextTool("pwd 20", NOW)?.payload;
  const second = resolveTextTool("pwd 20", NOW)?.payload;
  assert.notEqual(first, second);
  assert.equal(resolveTextTool("pwd 3", NOW), null);
  assert.equal(resolveTextTool("pwd 129", NOW), null);
  assert.equal(resolveTextTool("pwd abc", NOW), null);
});

// --- Dates ----------------------------------------------------------------

test("adds days to today", () => {
  assert.equal(resolveTextTool("今天+30天", NOW)?.payload, "2027-01-20");
  assert.equal(resolveTextTool("明天", NOW)?.payload, "2026-12-22");
  assert.equal(resolveTextTool("昨天", NOW)?.payload, "2026-12-20");
  assert.equal(resolveTextTool("明天+3天", NOW)?.payload, "2026-12-25");
  assert.match(resolveTextTool("今天+30天", NOW)?.subtitle ?? "", /周三/);
  // English weekday words stay out of the way of the translation tool.
  assert.equal(resolveTextTool("today", NOW), null);
  assert.equal(resolveTextTool("tomorrow", NOW), null);
});

test("adds offsets to an explicit date", () => {
  assert.equal(resolveTextTool("2026-01-01+90d", NOW)?.payload, "2026-04-01");
  assert.equal(resolveTextTool("2026-01-31+1个月", NOW)?.payload, "2026-02-28");
  assert.equal(resolveTextTool("2024-02-29+1年", NOW)?.payload, "2025-02-28");
  assert.equal(resolveTextTool("2026-12-31-1天", NOW)?.payload, "2026-12-30");
  assert.equal(resolveTextTool("2026-01-01+2周", NOW)?.payload, "2026-01-15");
});

test("computes the distance between two dates", () => {
  const result = resolveTextTool("2026-01-01 到 2026-12-31", NOW);
  assert.equal(result?.payload, "364 天 · 261 个工作日");
  assert.match(result?.title ?? "", /^364 天$/);
  // Swapped order gives the same answer.
  assert.equal(
    resolveTextTool("2026-12-31 to 2026-01-01", NOW)?.payload,
    "364 天 · 261 个工作日",
  );
  // "从 … 到 …" and the arrow form both work.
  assert.equal(
    resolveTextTool("从 2026-01-01 到 2026-01-31", NOW)?.payload,
    "30 天 · 22 个工作日",
  );
  assert.equal(
    resolveTextTool("2026-01-01 → 2026-01-31", NOW)?.payload,
    "30 天 · 22 个工作日",
  );
  // Compact separators without spaces.
  assert.equal(
    resolveTextTool("2026-01-01到2026-01-31", NOW)?.payload,
    "30 天 · 22 个工作日",
  );
  assert.equal(
    resolveTextTool("2026-01-01~2026-01-31", NOW)?.payload,
    "30 天 · 22 个工作日",
  );
});

test("resolves weekday names relative to the current week", () => {
  // NOW is Monday 2026-12-21.
  assert.equal(resolveTextTool("本周五", NOW)?.payload, "2026-12-25");
  assert.equal(resolveTextTool("下周一", NOW)?.payload, "2026-12-28");
  assert.equal(resolveTextTool("上周日", NOW)?.payload, "2026-12-20");
  assert.equal(resolveTextTool("下周五", NOW)?.payload, "2027-01-01");
});

test("date helpers validate input strictly", () => {
  assert.equal(parseYmd("2026-02-30"), null);
  assert.equal(parseYmd("2026-02-28")?.getDate(), 28);
  assert.equal(formatYmd(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(countWorkdays(new Date(2026, 11, 21), new Date(2026, 11, 25)), 5);
  assert.equal(countWorkdays(new Date(2026, 11, 26), new Date(2026, 11, 27)), 0);
  assert.equal(resolveTextTool("2026-13-01+1d", NOW), null);
});

test("bare dates stay timestamps, not date math", () => {
  const result = resolveTextTool("2026-10-19", NOW);
  assert.equal(result?.subtitle, "时间 → 时间戳");
});

test("explicit prefixes win over auto date detection", () => {
  const hashed = resolveTextTool("md5 今天+1天", NOW);
  assert.equal(hashed?.subtitle, "MD5 · Enter 复制");
  const encoded = resolveTextTool("b64 2026-01-01+90d", NOW);
  assert.equal(encoded?.payload, Buffer.from("2026-01-01+90d", "utf8").toString("base64"));
  // "ts" still converts a date, because that is what the prefix means.
  assert.equal(resolveTextTool("ts 2026-01-01", NOW)?.subtitle, "时间 → 时间戳");
});

// --- Isolation ------------------------------------------------------------

test("quick tools leave unrelated input alone", () => {
  assert.equal(resolveTextTool("hello world", NOW), null);
  assert.equal(resolveTextTool("1password", NOW), null);
  assert.equal(resolveTextTool("chrome", NOW), null);
  assert.equal(resolveTextTool("1+2", NOW), null);
  assert.equal(resolveTextTool("uuid extra words", NOW), null);
});
