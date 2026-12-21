import assert from "node:assert/strict";
import test from "node:test";
import {
  expandPhrase,
  matchQuickPhrases,
  normalizeQuickPhrases,
  type QuickPhrase,
} from "../src/core/quick-phrases";

const context = (clipboard = "剪贴板内容") => ({
  now: new Date(2026, 0, 5, 9, 3, 7),
  clipboard: () => clipboard,
});

test("expands date, time and clipboard variables", () => {
  assert.equal(
    expandPhrase("{date} {time} {datetime}", context()),
    "2026-01-05 09:03:07 2026-01-05 09:03:07",
  );
  assert.equal(expandPhrase("{year}/{month}/{day} {weekday}", context()), "2026/01/05 星期一");
  assert.equal(expandPhrase("引用：{clipboard}", context("abc")), "引用：abc");
});

test("unknown variables and escaped braces stay literal", () => {
  assert.equal(expandPhrase("{name} {{date}}", context()), "{name} {date}");
});

test("clipboard is read only when used", () => {
  let reads = 0;
  expandPhrase("{date}", { now: new Date(), clipboard: () => String(++reads) });
  assert.equal(reads, 0);
  assert.equal(expandPhrase("{clipboard}{clipboard}", { now: new Date(), clipboard: () => String(++reads) }), "11");
});

test("normalize drops invalid rows and duplicate ids", () => {
  const phrases = normalizeQuickPhrases([
    { id: "a", abbr: " ad dr ", title: "地址", content: "上海" },
    { id: "a", abbr: "x", title: "", content: "dup" },
    { id: "b", abbr: "", title: "", content: "no key" },
    { id: "c", abbr: "c", title: "", content: "" },
    "junk",
  ]);
  assert.deepEqual(phrases, [{ id: "a", abbr: "addr", title: "地址", content: "上海" }]);
});

test("abbreviation and title matching", () => {
  const phrases: QuickPhrase[] = [
    { id: "1", abbr: "addr", title: "公司地址", content: "…" },
    { id: "2", abbr: "sig", title: "邮件签名", content: "…" },
  ];
  assert.equal(matchQuickPhrases(phrases, "addr")[0].phrase.id, "1");
  assert.equal(matchQuickPhrases(phrases, "addr")[0].score, 1700);
  assert.equal(matchQuickPhrases(phrases, "ad")[0].phrase.id, "1");
  assert.equal(matchQuickPhrases(phrases, "签名")[0].phrase.id, "2");
  assert.equal(matchQuickPhrases(phrases, "yjqm")[0].phrase.id, "2");
  assert.deepEqual(matchQuickPhrases(phrases, "zzz"), []);
  assert.deepEqual(matchQuickPhrases(phrases, "a"), []);
});
