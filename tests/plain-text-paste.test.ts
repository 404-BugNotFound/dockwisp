import assert from "node:assert/strict";
import test from "node:test";
import { plainTextCopyFeedback, plainTextPasteCandidate } from "../src/core/plain-text-paste";
import { readFileSync } from "node:fs";
import path from "node:path";

test("rich HTML paste produces a plain-text copy candidate", () => {
  assert.deepEqual(
    plainTextPasteCandidate({ types: ["text/plain", "text/html"], text: "Dockwisp 链接" }),
    { text: "Dockwisp 链接", source: "html" },
  );
});

test("URI-list paste produces a candidate and can fall back to its URI text", () => {
  assert.deepEqual(
    plainTextPasteCandidate({ types: ["text/uri-list"], text: "", uriList: "https://dockwisp.test/" }),
    { text: "https://dockwisp.test/", source: "uri-list" },
  );
});

test("ordinary typing and plain-text-only paste produce no candidate", () => {
  assert.equal(plainTextPasteCandidate({ types: [], text: "typed" }), null);
  assert.equal(plainTextPasteCandidate({ types: ["text/plain"], text: "pasted" }), null);
});

test("successful execution has an explicit copied state", () => {
  assert.deepEqual(plainTextCopyFeedback({ ok: true }), { ok: true, message: "已复制" });
  assert.deepEqual(
    plainTextCopyFeedback({ ok: false, message: "剪贴板被向日葵占用" }),
    { ok: false, message: "剪贴板被向日葵占用" },
  );
});

test("successful copy consumes the one-paste context", () => {
  const source = readFileSync(path.join(process.cwd(), "src/renderer/launcher/app.js"), "utf8");
  assert.match(source, /const context = plainTextPasteContext/);
  assert.match(source, /api\.copyPlainText\(context\.text\)/);
  assert.match(source, /if \(plainTextPasteContext === context\) clearPlainTextPasteContext\(\)/);
  assert.match(source, /if \(result && result\.ok\) \{[\s\S]*?match\.subtitle = "已复制"/);
});

test("programmatic query changes clear the contextual paste action", () => {
  const source = readFileSync(path.join(process.cwd(), "src/renderer/launcher/app.js"), "utf8");
  assert.match(source, /function clearPlainTextPasteContext\(\)/);
  assert.match(source, /api\.onSetQuery\(\(text\) => \{[\s\S]*?clearPlainTextPasteContext\(\)/);
  assert.match(source, /function enterFileTagMode\(paths\) \{\s*clearPlainTextPasteContext\(\)/);
  assert.match(source, /closeSettings\(\);\s*clearPlainTextPasteContext\(\);\s*query\.value = plugin\.name/);
});
