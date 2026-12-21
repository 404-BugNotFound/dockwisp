import assert from "node:assert/strict";
import test from "node:test";
import { formatJson, lineColumn } from "../src/core/json-format";
import { colorFormats, toHsl } from "../src/core/color-format";
import { testRegex, testRegexSafely } from "../src/core/regex-tester";

test("json format, minify and sort", () => {
  assert.equal(formatJson('{"b":1,"a":[1,2]}', { mode: "format" }).output, '{\n  "b": 1,\n  "a": [\n    1,\n    2\n  ]\n}');
  assert.equal(formatJson('{ "b": 1, "a": 2 }', { mode: "minify", sortKeys: true }).output, '{"a":2,"b":1}');
  assert.equal(formatJson('{"a":1}', { mode: "format", indent: "tab" }).output, '{\n\t"a": 1\n}');
});

test("json errors carry a line and column", () => {
  const result = formatJson('{\n  "a": 1,\n  "b": }', { mode: "format" });
  assert.equal(result.ok, false);
  assert.equal(result.error?.line, 3);
  assert.equal(result.error?.column, 8);
  assert.equal(formatJson('{"a":1', { mode: "format" }).error?.column, 7);
  assert.equal(formatJson("[1,]", { mode: "format" }).error?.position, 3);
  assert.equal(formatJson("   ", { mode: "format" }).ok, false);
  assert.deepEqual(lineColumn("ab\ncd", 4), { line: 2, column: 2 });
});

test("color formats", () => {
  assert.deepEqual(colorFormats({ r: 255, g: 136, b: 0 }), {
    hex: "#FF8800",
    rgb: "rgb(255, 136, 0)",
    hsl: "hsl(32, 100%, 50%)",
  });
  assert.deepEqual(toHsl({ r: 128, g: 128, b: 128 }), { h: 0, s: 0, l: 50 });
});

test("regex matches, groups and replace", () => {
  const result = testRegex({ pattern: "(\\w)(?<d>\\d)", flags: "g", text: "a1 b2 c", replacement: "$<d>$1" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.matches.map((match) => match.text), ["a1", "b2"]);
  assert.deepEqual(result.matches[1].groups, ["b", "2"]);
  assert.deepEqual(result.matches[1].named, { d: "2" });
  assert.equal(result.replaced, "1a 2b c");
  assert.equal(testRegex({ pattern: "x", flags: "", text: "xx" }).matches.length, 1);
  assert.equal(testRegex({ pattern: "(", flags: "g", text: "" }).ok, false);
  assert.equal(testRegex({ pattern: "a", flags: "gg", text: "" }).ok, false);
  assert.equal(testRegex({ pattern: "a*", flags: "g", text: "baa" }).matches.length, 3);
});

test("catastrophic backtracking times out instead of hanging", () => {
  const result = testRegexSafely({ pattern: "^(a+)+$", flags: "", text: "a".repeat(40) + "!" }, 200);
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /中止/);
  assert.equal(testRegexSafely({ pattern: "\\d+", flags: "g", text: "1 22" }).matches.length, 2);
});
