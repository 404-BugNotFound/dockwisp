import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RENAME_RULES, planRenames, previewRename } from "../src/core/batch-rename";
import {
  buildEnvReadScript,
  buildEnvScript,
  dedupePathList,
  envNameProblem,
  parseEnvJson,
  psQuote,
  splitPathList,
} from "../src/core/env-vars";
import { normalizeNotes, noteTitle, todoProgress } from "../src/core/sticky-notes";

const rules = (patch: Partial<typeof DEFAULT_RENAME_RULES>) => ({ ...DEFAULT_RENAME_RULES, ...patch });

test("rename: find/replace, case, affixes, extension", () => {
  const preview = previewRename(["IMG_001.JPG", "IMG_002.JPG"], rules({ find: "img_", replace: "photo-", caseMode: "lower", suffix: "_x", changeExtension: true, extension: ".jpeg" }));
  assert.deepEqual(preview.map((row) => row.to), ["photo-001_x.jpeg", "photo-002_x.jpeg"]);
  assert.ok(preview.every((row) => row.changed && !row.problem));
});

test("rename: numbering template and regex", () => {
  const preview = previewRename(["a.txt", "b.txt", "c.txt"], rules({ template: "{name}-{n}", start: 9, step: 1, pad: 2 }));
  assert.deepEqual(preview.map((row) => row.to), ["a-09.txt", "b-10.txt", "c-11.txt"]);
  assert.equal(previewRename(["x1y.md"], rules({ find: "(\\d)", replace: "[$1]", useRegex: true }))[0].to, "x[1]y.md");
  assert.match(previewRename(["a"], rules({ find: "(", useRegex: true }))[0].problem, /无效/);
});

test("rename: invalid names and duplicates are flagged", () => {
  assert.match(previewRename(["a.txt"], rules({ prefix: "a:" }))[0].problem, /非法/);
  assert.match(previewRename(["a.txt"], rules({ template: "con" }))[0].problem, /保留/);
  const dup = previewRename(["a.txt", "b.txt"], rules({ template: "same" }));
  assert.ok(dup.every((row) => row.problem === "与其他文件重名"));
});

test("rename plan orders chains and breaks cycles", () => {
  const chain = planRenames([{ from: "a", to: "b" }, { from: "b", to: "c" }], (i) => `t${i}`);
  assert.deepEqual(chain, [{ from: "b", to: "c" }, { from: "a", to: "b" }]);
  const cycle = planRenames([{ from: "a", to: "b" }, { from: "b", to: "a" }], (i) => `t${i}`);
  assert.equal(cycle.length, 3);
  assert.deepEqual(cycle[0], { from: "a", to: "t0" });
  assert.deepEqual(planRenames([{ from: "A.txt", to: "a.txt" }], () => "t"), [{ from: "A.txt", to: "a.txt" }]);
});

test("env: JSON parsing and path lists", () => {
  const output = JSON.stringify([
    { name: "TEMP", value: "%USERPROFILE%\\AppData\\Local\\Temp", kind: "ExpandString" },
    { name: "Path", value: "%USERPROFILE%\\bin;C:\\工具", kind: "ExpandString" },
    { name: "EMPTY", value: "", kind: "String" },
    { name: "NUM", value: "1", kind: "DWord" },
  ]);
  const vars = parseEnvJson(output);
  assert.deepEqual(vars.map((item) => item.name), ["EMPTY", "Path", "TEMP"]);
  assert.equal(vars[1].expand, true);
  assert.equal(vars[1].value, "%USERPROFILE%\\bin;C:\\工具");
  assert.equal(vars[0].value, "");
  assert.deepEqual(parseEnvJson('{"name":"A","value":"1","kind":"String"}').map((item) => item.name), ["A"]);
  assert.deepEqual(parseEnvJson(""), []);
  assert.match(buildEnvReadScript("system"), /DoNotExpandEnvironmentNames/);
  assert.deepEqual(splitPathList("a; b;;c;"), ["a", "b", "c"]);
  assert.deepEqual(dedupePathList(["C:\\A\\", "c:\\a", "D:\\"]), ["C:\\A\\", "D:\\"]);
  assert.equal(envNameProblem("A=B"), "变量名不能包含 = 或以空白开头");
});

test("env script quotes values and targets the right key", () => {
  assert.equal(psQuote("it's"), "'it''s'");
  const script = buildEnvScript("user", [{ name: "X", value: "a'b;%Y%", expand: true }, { name: "OLD", value: null }]);
  assert.match(script, /HKCU:\\Environment/);
  assert.match(script, /-PropertyType ExpandString -Value 'a''b;%Y%'/);
  assert.match(script, /Remove-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name 'OLD'/);
  assert.match(buildEnvScript("system", [{ name: "X", value: "1" }]), /HKLM:/);
  assert.throws(() => buildEnvScript("user", [{ name: "=bad", value: "" }]));
});

test("sticky notes normalize, title and todo progress", () => {
  const notes = normalizeNotes([
    { id: "n1", text: "[x] 买菜\n[ ] 写周报", color: "nope", pinned: true, bounds: { x: 1, y: 2, width: 300, height: 260 } },
    { id: "n1", text: "dup" },
    { id: "bad id!", text: "x" },
  ]);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].color, "yellow");
  assert.deepEqual(notes[0].bounds, { x: 1, y: 2, width: 300, height: 260 });
  assert.equal(noteTitle(notes[0].text), "买菜");
  assert.equal(noteTitle("\n  \n"), "空白便签");
  assert.deepEqual(todoProgress(notes[0].text), { done: 1, total: 2 });
});
