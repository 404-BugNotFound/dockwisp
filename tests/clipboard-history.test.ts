import assert from "node:assert/strict";
import test from "node:test";
import {
  addClipboardEntry,
  CLIPBOARD_IMAGE_LIMIT,
  CLIPBOARD_MAX_AGE_MS,
  CLIPBOARD_TEXT_LIMIT,
  clipboardPreview,
  fingerprint,
  parseClipboardIndex,
  pruneClipboardEntries,
  relativeTime,
  searchClipboard,
  shouldSkipClipboard,
  type ClipboardEntry,
} from "../src/core/clipboard-history";

function text(id: string, value: string, copiedAt: number): ClipboardEntry {
  return { id, kind: "text", text: value, hash: fingerprint(value), createdAt: copiedAt, copiedAt };
}

function image(id: string, copiedAt: number): ClipboardEntry {
  return { id, kind: "image", width: 10, height: 10, hash: `img-${id}`, createdAt: copiedAt, copiedAt };
}

test("re-copying the same text moves it to the top without duplicating", () => {
  const now = 1_000_000;
  let list = [text("a", "hello", now - 10), text("b", "world", now - 5)];
  list = pruneClipboardEntries(list, now).entries;
  const result = addClipboardEntry(list, text("c", "hello", now), now);
  assert.equal(result.entries.length, 2);
  assert.equal(result.entries[0].id, "a", "keeps the original id");
  assert.equal(result.entries[0].copiedAt, now);
  assert.equal(result.entries[0].createdAt, now - 10);
  assert.deepEqual(result.removed, []);
});

test("text and image limits are enforced separately", () => {
  const now = 10_000_000;
  const entries: ClipboardEntry[] = [];
  for (let index = 0; index < CLIPBOARD_TEXT_LIMIT + 5; index += 1) {
    entries.push(text(`t${index}`, `v${index}`, now - index));
  }
  for (let index = 0; index < CLIPBOARD_IMAGE_LIMIT + 3; index += 1) {
    entries.push(image(`i${index}`, now - index));
  }
  const pruned = pruneClipboardEntries(entries, now);
  assert.equal(pruned.entries.filter((entry) => entry.kind === "text").length, CLIPBOARD_TEXT_LIMIT);
  assert.equal(pruned.entries.filter((entry) => entry.kind === "image").length, CLIPBOARD_IMAGE_LIMIT);
  assert.equal(pruned.removed.length, 8);
  // The oldest ones go first.
  assert.ok(pruned.removed.some((entry) => entry.id === `t${CLIPBOARD_TEXT_LIMIT + 4}`));
  assert.ok(!pruned.removed.some((entry) => entry.id === "t0"));
});

test("entries older than 30 days expire", () => {
  const now = CLIPBOARD_MAX_AGE_MS * 3;
  const pruned = pruneClipboardEntries(
    [text("new", "a", now - 1000), text("old", "b", now - CLIPBOARD_MAX_AGE_MS - 1)],
    now,
  );
  assert.deepEqual(pruned.entries.map((entry) => entry.id), ["new"]);
  assert.deepEqual(pruned.removed.map((entry) => entry.id), ["old"]);
});

test("privacy formats skip recording", () => {
  assert.equal(shouldSkipClipboard({}), false);
  assert.equal(shouldSkipClipboard({ excludeFromMonitor: true }), true);
  assert.equal(shouldSkipClipboard({ viewerIgnore: true }), true);
  assert.equal(shouldSkipClipboard({ canIncludeInHistory: 0 }), true);
  assert.equal(shouldSkipClipboard({ canIncludeInHistory: 1 }), false);
  assert.equal(shouldSkipClipboard({ canUploadToCloud: 0 }), true);
  assert.equal(shouldSkipClipboard({ canIncludeInHistory: -1, canUploadToCloud: -1 }), false);
});

test("search matches every term in text and file paths", () => {
  const now = 5_000;
  const entries: ClipboardEntry[] = [
    text("a", "Hello Dockwisp world", now),
    { id: "f", kind: "files", files: ["C:\\work\\report.pdf"], hash: "f", createdAt: now, copiedAt: now },
    image("i", now),
  ];
  assert.deepEqual(searchClipboard(entries, "").map((entry) => entry.id), ["a", "f", "i"]);
  assert.deepEqual(searchClipboard(entries, "hello world").map((entry) => entry.id), ["a"]);
  assert.deepEqual(searchClipboard(entries, "report").map((entry) => entry.id), ["f"]);
  assert.deepEqual(searchClipboard(entries, "图片").map((entry) => entry.id), ["i"]);
  assert.deepEqual(searchClipboard(entries, "nothing"), []);
});

test("preview flattens whitespace and summarises files", () => {
  assert.equal(clipboardPreview(text("a", "  a\n\nb\tc ", 0)), "a b c");
  assert.equal(clipboardPreview(text("a", "x".repeat(100), 0), 10), `${"x".repeat(10)}…`);
  assert.equal(
    clipboardPreview({ id: "f", kind: "files", files: ["C:\\a.txt", "D:\\dir\\"], hash: "", createdAt: 0, copiedAt: 0 }),
    "a.txt、dir",
  );
  assert.equal(clipboardPreview(image("i", 0)), "图片 10×10");
});

test("relative time labels", () => {
  const now = 100 * 24 * 3600 * 1000;
  assert.equal(relativeTime(now - 5_000, now), "刚刚");
  assert.equal(relativeTime(now - 3 * 60_000, now), "3 分钟前");
  assert.equal(relativeTime(now - 2 * 3600_000, now), "2 小时前");
  assert.equal(relativeTime(now - 5 * 24 * 3600_000, now), "5 天前");
});

test("index parsing drops malformed rows", () => {
  const parsed = parseClipboardIndex([
    { id: "ok", kind: "text", text: "a", hash: "h", copiedAt: 1 },
    { id: "../evil", kind: "text", text: "a", hash: "h", copiedAt: 1 },
    { id: "f", kind: "files", files: [], hash: "h", copiedAt: 1 },
    { id: "i", kind: "image", hash: "h", copiedAt: 1, thumbnail: "javascript:alert(1)" },
    null,
    "x",
  ]);
  assert.deepEqual(parsed.map((entry) => entry.id), ["ok", "i"]);
  assert.equal(parsed[1].thumbnail, undefined);
  assert.deepEqual(parseClipboardIndex({}), []);
});

test("fingerprint is stable and distinguishes content", () => {
  assert.equal(fingerprint("abc"), fingerprint("abc"));
  assert.notEqual(fingerprint("abc"), fingerprint("abd"));
});
