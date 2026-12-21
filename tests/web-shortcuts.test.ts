import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_WEB_SHORTCUTS,
  isValidShortcutUrl,
  matchWebShortcut,
  normalizeWebShortcuts,
} from "../src/core/web-shortcuts";

test("keyword plus terms builds an encoded url", () => {
  const hit = matchWebShortcut(DEFAULT_WEB_SHORTCUTS, "bd 天气 上海");
  assert.equal(hit?.shortcut.id, "baidu");
  assert.equal(hit?.url, "https://www.baidu.com/s?wd=%E5%A4%A9%E6%B0%94%20%E4%B8%8A%E6%B5%B7");
  assert.equal(matchWebShortcut(DEFAULT_WEB_SHORTCUTS, "GH electron")?.url, "https://github.com/search?q=electron");
  assert.equal(
    matchWebShortcut(DEFAULT_WEB_SHORTCUTS, "bili a&b")?.url,
    "https://search.bilibili.com/all?keyword=a%26b",
  );
});

test("keyword alone or unknown keyword does not match", () => {
  assert.equal(matchWebShortcut(DEFAULT_WEB_SHORTCUTS, "bd"), null);
  assert.equal(matchWebShortcut(DEFAULT_WEB_SHORTCUTS, "bd   "), null);
  assert.equal(matchWebShortcut(DEFAULT_WEB_SHORTCUTS, "bdx 1"), null);
  assert.equal(matchWebShortcut(DEFAULT_WEB_SHORTCUTS, "chrome"), null);
});

test("a url without {query} opens on the bare keyword", () => {
  const shortcuts = [{ id: "x", keyword: "mail", title: "邮箱", url: "https://mail.example.com" }];
  assert.equal(matchWebShortcut(shortcuts, "mail")?.url, "https://mail.example.com");
  assert.equal(matchWebShortcut(shortcuts, "mail abc"), null);
});

test("normalize: defaults when unset, drops bad and duplicate rows", () => {
  assert.equal(normalizeWebShortcuts(undefined).length, DEFAULT_WEB_SHORTCUTS.length);
  assert.deepEqual(normalizeWebShortcuts([]), []);
  const result = normalizeWebShortcuts([
    { id: "a", keyword: "so", title: "", url: "https://so.com/s?q={query}" },
    { id: "b", keyword: "SO", title: "dup", url: "https://x.com/{query}" },
    { id: "c", keyword: "js", title: "bad", url: "javascript:alert(1)" },
    { id: "d", keyword: "", title: "no key", url: "https://x.com" },
  ]);
  assert.deepEqual(result, [{ id: "a", keyword: "so", title: "so", url: "https://so.com/s?q={query}" }]);
});

test("only http and https urls are valid", () => {
  assert.equal(isValidShortcutUrl("https://a.com/?q={query}"), true);
  assert.equal(isValidShortcutUrl("file:///C:/x"), false);
  assert.equal(isValidShortcutUrl("not a url"), false);
});
