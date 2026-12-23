import assert from "node:assert/strict";
import test from "node:test";
import { formatPageProblem, PageProblemLimiter } from "../src/main/page-diagnostics";

test("page problems log the page, kind, file:line and a one-line message", () => {
  assert.equal(
    formatPageProblem({
      page: "superpanel",
      kind: "console-error",
      message: "Uncaught SyntaxError: Identifier 'tool' has already been declared",
      source: "file:///C:/Program%20Files/Dockwisp/resources/app.asar/dist/renderer/tools/common.js?x=1",
      line: 1,
    }),
    "page=superpanel kind=console-error source=common.js:1 message=Uncaught SyntaxError: Identifier 'tool' has already been declared",
  );
  assert.equal(
    formatPageProblem({ page: "qrcode", kind: "preload-error", message: "boom\n  at x", source: "C:\\app\\dist\\preload\\tool.js" }),
    "page=qrcode kind=preload-error source=tool.js message=boom at x",
  );
  assert.equal(
    formatPageProblem({ page: "color", kind: "renderer-gone", message: "reason=crashed exitCode=1" }),
    "page=color kind=renderer-gone message=reason=crashed exitCode=1",
  );
});

test("page problem messages drop long quoted data and stay short", () => {
  const secret = "x".repeat(40);
  const line = formatPageProblem({ page: "superpanel", kind: "console-error", message: `Unexpected token in "${secret}"` });
  assert.ok(!line.includes(secret));
  assert.match(line, /message=Unexpected token in "…"$/);
  const long = formatPageProblem({ page: "p", kind: "console-error", message: "e ".repeat(300) });
  assert.ok(long.length < 260);
  assert.ok(long.endsWith("…"));
});

test("identical page problems are logged once per window with a repeat count", () => {
  const limiter = new PageProblemLimiter(60_000);
  assert.equal(limiter.admit("a", 0), "a");
  assert.equal(limiter.admit("a", 1_000), null);
  assert.equal(limiter.admit("a", 2_000), null);
  assert.equal(limiter.admit("b", 2_000), "b");
  assert.equal(limiter.admit("a", 60_000), "a (suppressed 2 repeats)");
  assert.equal(limiter.admit("a", 61_000), null);
  assert.equal(limiter.admit("same text", 0, "log-1 same text"), "same text");
  assert.equal(limiter.admit("same text", 0, "log-2 same text"), "same text");
});

test("the page problem limiter keeps a bounded number of keys", () => {
  const limiter = new PageProblemLimiter(60_000, 3);
  for (const key of ["a", "b", "c", "d"]) assert.equal(limiter.admit(key, 0), key);
  assert.equal(limiter.admit("a", 1), "a", "the oldest key was evicted");
  assert.equal(limiter.admit("d", 1), null);
});
