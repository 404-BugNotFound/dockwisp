import assert from "node:assert/strict";
import test from "node:test";
import {
  appHotkeySlots,
  changedHotkeySlots,
  findHotkeyConflicts,
  hotkeyConflictMessage,
  type HotkeySlot,
} from "../src/core/hotkey-conflicts";

const slots = (overrides: Partial<Record<string, string>> = {}): HotkeySlot[] => [
  { id: "launcher", label: "呼出 Dockwisp", hotkey: overrides.launcher ?? "Alt+Space" },
  { id: "screenshot", label: "截图", hotkey: overrides.screenshot ?? "Alt+Shift+S" },
  { id: "topmost", label: "窗口置顶", hotkey: overrides.topmost ?? "Ctrl+Alt+T" },
  { id: "clipboard", label: "剪贴板历史", hotkey: overrides.clipboard ?? "Alt+V" },
  { id: "superPanel", label: "超级面板", hotkey: overrides.superPanel ?? "Ctrl+Alt+Space" },
];

test("default hotkeys do not conflict", () => {
  assert.deepEqual(findHotkeyConflicts(slots()), []);
});

test("removed plain-text hotkey is not a registration slot", () => {
  const settings = {
    hotkey: "Alt+Space",
    screenshotHotkey: "Alt+Shift+S",
    topmostHotkey: "Ctrl+Alt+T",
    clipboardEnabled: true,
    clipboardHotkey: "Alt+V",
    superPanelHotkey: "Ctrl+Alt+Space",
    shortcutBindings: [],
  };
  assert.equal(appHotkeySlots(settings).some((slot) => slot.id === "plainText"), false);
});

test("same combination in another spelling or order conflicts", () => {
  const list = slots({ screenshot: "v+alt" });
  const conflicts = findHotkeyConflicts(list);
  assert.equal(conflicts.length, 1);
  assert.deepEqual([conflicts[0].first.id, conflicts[0].second.id], ["screenshot", "clipboard"]);
  assert.equal(
    hotkeyConflictMessage(list, ["screenshot"]),
    "「截图」快捷键 v+alt 与「剪贴板历史」冲突",
  );
  assert.equal(
    hotkeyConflictMessage(list, ["clipboard"]),
    "「剪贴板历史」快捷键 Alt+V 与「截图」冲突",
  );
  assert.equal(
    hotkeyConflictMessage(slots({ superPanel: "Control+Alt+T" }), ["superPanel"]),
    "「超级面板」快捷键 Control+Alt+T 与「窗口置顶」冲突",
  );
});

test("empty hotkeys never conflict", () => {
  assert.deepEqual(findHotkeyConflicts(slots({ clipboard: "" })), []);
});

test("result bindings take part, and only changed slots are reported", () => {
  const list = [...slots(), { id: "binding:code", label: "VS Code", hotkey: "Ctrl+Alt+T" }];
  assert.equal(hotkeyConflictMessage(list, ["screenshot"]), "");
  assert.equal(
    hotkeyConflictMessage(list, ["topmost"]),
    "「窗口置顶」快捷键 Ctrl+Alt+T 与「VS Code」冲突",
  );
  assert.equal(hotkeyConflictMessage(list, ["binding:code"]), "「VS Code」快捷键 Ctrl+Alt+T 与「窗口置顶」冲突");
});

test("three slots on one combination report every pair", () => {
  const list = slots({ screenshot: "Alt+V", topmost: "Alt+V" });
  assert.equal(findHotkeyConflicts(list).length, 3);
});

test("settings patch: changed hotkey that collides is reported, disabled clipboard is free", () => {
  const settings = {
    hotkey: "Alt+Space",
    screenshotHotkey: "Alt+Shift+S",
    topmostHotkey: "",
    clipboardEnabled: true,
    clipboardHotkey: "Alt+V",
    superPanelHotkey: "",
    shortcutBindings: [{ id: "x", hotkey: "Ctrl+Alt+K", target: { title: "记事本" } }],
  };
  const before = appHotkeySlots(settings);
  const draft = appHotkeySlots({ ...settings, superPanelHotkey: "alt+v" });
  assert.deepEqual(changedHotkeySlots(before, draft), ["superPanel"]);
  assert.equal(
    hotkeyConflictMessage(draft, changedHotkeySlots(before, draft)),
    "「超级面板」快捷键 alt+v 与「剪贴板历史」冲突",
  );
  const binding = appHotkeySlots({ ...settings, topmostHotkey: "Ctrl+Alt+K" });
  assert.equal(
    hotkeyConflictMessage(binding, changedHotkeySlots(before, binding)),
    "「窗口置顶」快捷键 Ctrl+Alt+K 与「记事本」冲突",
  );
  const off = { ...settings, clipboardEnabled: false };
  const freed = appHotkeySlots({ ...off, screenshotHotkey: "Alt+V" });
  assert.equal(hotkeyConflictMessage(freed, changedHotkeySlots(appHotkeySlots(off), freed)), "");
  // Same combination re-typed in another order is not a change.
  assert.deepEqual(changedHotkeySlots(before, appHotkeySlots({ ...settings, clipboardHotkey: "v+alt" })), []);
});
