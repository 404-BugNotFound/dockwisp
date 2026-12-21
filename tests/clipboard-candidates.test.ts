import assert from "node:assert/strict";
import test from "node:test";
import { clipboardCandidates } from "../src/core/clipboard-candidates";

test("minified JSON offers formatting", () => {
  const [candidate] = clipboardCandidates({ kind: "text", text: '{"a":1,"b":[2]}' });
  assert.equal(candidate.type, "json-format");
  assert.equal(candidate.value, '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}');
});

test("already formatted or invalid JSON offers nothing", () => {
  assert.deepEqual(clipboardCandidates({ kind: "text", text: '{\n  "a": 1\n}' }), []);
  assert.deepEqual(clipboardCandidates({ kind: "text", text: "{not json" }), []);
});

test("URLs offer open and QR", () => {
  const types = clipboardCandidates({ kind: "text", text: " https://example.com/a?b=1 " }).map(
    (item) => item.type,
  );
  assert.deepEqual(types, ["url-open", "url-qr"]);
  const [www] = clipboardCandidates({ kind: "text", text: "www.example.com" });
  assert.equal(www.value, "https://www.example.com");
  assert.deepEqual(clipboardCandidates({ kind: "text", text: "see https://example.com" }), []);
});

test("existing paths offer open and reveal, quotes stripped", () => {
  const candidates = clipboardCandidates(
    { kind: "text", text: '"C:\\Users\\me\\a b.txt"' },
    (path) => path === "C:\\Users\\me\\a b.txt",
  );
  assert.deepEqual(
    candidates.map((item) => [item.type, item.value]),
    [
      ["path-open", "C:\\Users\\me\\a b.txt"],
      ["path-reveal", "C:\\Users\\me\\a b.txt"],
    ],
  );
  assert.deepEqual(clipboardCandidates({ kind: "text", text: "C:\\missing" }, () => false), []);
});

test("copied files offer open and reveal of the first file", () => {
  const [open, reveal] = clipboardCandidates({ kind: "files", files: ["D:\\a.png", "D:\\b.png"] });
  assert.equal(open.type, "path-open");
  assert.match(open.title, /2 个/);
  assert.equal(reveal.value, "D:\\a.png");
});

test("plain text offers nothing", () => {
  assert.deepEqual(clipboardCandidates({ kind: "text", text: "hello world" }), []);
  assert.deepEqual(clipboardCandidates({ kind: "text", text: "   " }), []);
});
