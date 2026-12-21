import assert from "node:assert/strict";
import test from "node:test";
import {
  acceleratorKey,
  bindingConflict,
  isUsableHotkey,
  matchAliases,
  upsertBinding,
  type ShortcutBinding,
} from "../src/core/shortcut-bindings";

const binding = (id: string, alias: string, hotkey = ""): ShortcutBinding => ({
  id,
  alias,
  hotkey,
  target: { id, kind: "app", title: id, subtitle: "", path: `C:\\${id}.exe` },
});

test("accelerators compare regardless of order and spelling", () => {
  assert.equal(acceleratorKey("Alt+Control+K"), acceleratorKey("ctrl+alt+k"));
  assert.equal(acceleratorKey("Shift+CommandOrControl+1"), "ctrl+shift+1");
});

test("hotkeys need a modifier unless they are function keys", () => {
  assert.equal(isUsableHotkey("Ctrl+Alt+K"), true);
  assert.equal(isUsableHotkey("F8"), true);
  assert.equal(isUsableHotkey("K"), false);
  assert.equal(isUsableHotkey("Ctrl+Alt"), false);
  assert.equal(isUsableHotkey("Ctrl+A+B"), false);
});

test("exact alias outranks prefixes", () => {
  const list = [binding("code", "vs"), binding("vscode-insiders", "vsi")];
  const hits = matchAliases(list, "VS");
  assert.equal(hits[0].binding.id, "code");
  assert.equal(hits[0].score, 2_600);
  assert.equal(hits[1].binding.id, "vscode-insiders");
  assert.deepEqual(matchAliases(list, "v"), []);
});

test("conflicts: duplicate alias or hotkey, reserved hotkeys, empty", () => {
  const list = [binding("a", "aa", "Ctrl+Alt+A")];
  assert.match(bindingConflict(list, { id: "b", alias: "AA", hotkey: "" }), /别名/);
  assert.match(bindingConflict(list, { id: "b", alias: "", hotkey: "Alt+Ctrl+A" }), /快捷键已用于「a」/);
  assert.equal(bindingConflict(list, { id: "a", alias: "aa", hotkey: "Ctrl+Alt+A" }), "");
  assert.match(
    bindingConflict([], { id: "b", alias: "", hotkey: "Alt+V" }, [{ hotkey: "Alt+V", label: "剪贴板历史" }]),
    /剪贴板历史/,
  );
  assert.match(bindingConflict([], { id: "b", alias: "", hotkey: "" }), /至少/);
  assert.match(bindingConflict([], { id: "b", alias: "a b", hotkey: "" }), /空格/);
});

test("upsert replaces by id and empty removes", () => {
  let list = upsertBinding([], binding("a", "x"));
  list = upsertBinding(list, binding("a", "y"));
  assert.deepEqual(list.map((item) => item.alias), ["y"]);
  assert.deepEqual(upsertBinding(list, binding("a", "")), []);
});
