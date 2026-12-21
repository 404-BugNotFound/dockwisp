import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  calcResult,
  formatJsonSelection,
  linkFromText,
  RIGHT_LONG_PRESS_MS,
  rightLongPressThreshold,
  superPanelModel,
  urlDecoded,
} from "../src/core/super-panel";
import { DEFAULT_WEB_SHORTCUTS } from "../src/core/web-shortcuts";
import { SettingsStore } from "../src/main/settings";

test("super panel hotkey defaults to Ctrl+Alt+Space and can be changed or cleared", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-superpanel-"));
  const settings = new SettingsStore(root);
  assert.equal(settings.get().superPanelHotkey, "Ctrl+Alt+Space");
  settings.update({ superPanelHotkey: "  Ctrl+Shift+Q " });
  assert.equal(new SettingsStore(root).get().superPanelHotkey, "Ctrl+Shift+Q");
  settings.update({ superPanelHotkey: "" });
  assert.equal(new SettingsStore(root).get().superPanelHotkey, "", "留空即关闭");
  settings.update({ superPanelHotkey: 1 as never });
  assert.equal(new SettingsStore(root).get().superPanelHotkey, "Ctrl+Alt+Space");
});

test("long right-press is off by default and only true turns it on", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-rclick-"));
  const settings = new SettingsStore(root);
  assert.equal(settings.get().rightLongPressSuperPanel, false);
  assert.equal(rightLongPressThreshold(settings.get().rightLongPressSuperPanel), 0, "关闭时钩子不拦右键");
  settings.update({ rightLongPressSuperPanel: true });
  assert.equal(new SettingsStore(root).get().rightLongPressSuperPanel, true);
  assert.equal(rightLongPressThreshold(true), RIGHT_LONG_PRESS_MS);
  assert.equal(RIGHT_LONG_PRESS_MS, 350);
  settings.update({ rightLongPressSuperPanel: "yes" as never });
  assert.equal(new SettingsStore(root).get().rightLongPressSuperPanel, false);
});

const types = (model: ReturnType<typeof superPanelModel>) => model?.actions.map((action) => action.type) ?? [];

test("empty selection gives no panel", () => {
  assert.equal(superPanelModel({ kind: "text", text: "   " }), null);
  assert.equal(superPanelModel({ kind: "files", files: [] }), null);
});

test("plain text offers translate, plain copy, QR, URL encode and web searches", () => {
  const model = superPanelModel({ kind: "text", text: "hello world" }, { webShortcuts: DEFAULT_WEB_SHORTCUTS });
  assert.equal(model?.subject, "text");
  const list = types(model);
  assert.deepEqual(list.slice(0, 4), ["translate", "copy-plain", "qrcode", "url-encode"]);
  assert.ok(!list.includes("calc"));
  assert.ok(!list.includes("json-format"));
  const baidu = model?.actions.find((action) => action.id === "web-search:baidu");
  assert.equal(baidu?.value, "https://www.baidu.com/s?wd=hello%20world");
  const encode = model?.actions.find((action) => action.type === "url-encode");
  assert.equal(encode?.value, "hello%20world");
  // Every id is unique so main can look actions up by id.
  const ids = model?.actions.map((action) => action.id) ?? [];
  assert.equal(new Set(ids).size, ids.length);
});

test("expressions put the calculator result first", () => {
  const model = superPanelModel({ kind: "text", text: "(2+3)*4 =" });
  assert.equal(model?.actions[0].type, "calc");
  assert.equal(model?.actions[0].value, "20");
  assert.equal(calcResult("10 km to m"), "10000 m");
  assert.equal(calcResult("42"), null);
  assert.equal(calcResult("hello"), null);
});

test("valid JSON offers formatting, invalid JSON does not", () => {
  const model = superPanelModel({ kind: "text", text: '{"a":1}' });
  const json = model?.actions.find((action) => action.type === "json-format");
  assert.equal(json?.value, '{\n  "a": 1\n}');
  assert.equal(formatJsonSelection("{a:1}"), null);
  assert.equal(formatJsonSelection("plain"), null);
});

test("percent-encoded text offers decoding", () => {
  assert.equal(urlDecoded("%E4%BD%A0%E5%A5%BD"), "你好");
  assert.equal(urlDecoded("a+b"), "a b");
  assert.equal(urlDecoded("100%"), null);
  assert.equal(urlDecoded("plain"), null);
  const list = types(superPanelModel({ kind: "text", text: "%E4%BD%A0%E5%A5%BD" }));
  assert.ok(list.includes("url-decode"));
});

test("a link offers open, QR and copy", () => {
  const model = superPanelModel({ kind: "text", text: " https://example.com/a?b=%20c " });
  assert.equal(model?.subject, "link");
  assert.deepEqual(types(model), ["open-url", "qrcode", "copy", "url-decode"]);
  assert.equal(model?.actions[0].value, "https://example.com/a?b=%20c");
  assert.equal(linkFromText("www.example.com"), "https://www.example.com");
  assert.equal(linkFromText("see https://example.com"), null);
});

test("files offer open, folder, path, hash; images add compress, known formats add convert", () => {
  const model = superPanelModel({ kind: "files", files: ["D:\\pics\\a.png", "D:\\docs\\b.bin"] });
  assert.equal(model?.subject, "files");
  assert.deepEqual(types(model), ["open-file", "reveal", "copy-path", "hash", "image-compress", "convert"]);
  const compress = model?.actions.find((action) => action.type === "image-compress");
  assert.deepEqual(compress?.files, ["D:\\pics\\a.png"]);
  const copy = model?.actions.find((action) => action.type === "copy-path");
  assert.equal(copy?.value, "D:\\pics\\a.png\r\nD:\\docs\\b.bin");
  const plain = superPanelModel({ kind: "files", files: ["D:\\docs\\b.bin"] });
  assert.deepEqual(types(plain), ["open-file", "reveal", "copy-path", "hash"]);
});

test("a selected text that is an existing path is handled like a file", () => {
  const model = superPanelModel(
    { kind: "text", text: '"C:\\Users\\me\\a b.jpg"' },
    { pathExists: (path) => path === "C:\\Users\\me\\a b.jpg" },
  );
  assert.equal(model?.subject, "files");
  assert.equal(model?.actions[0].value, "C:\\Users\\me\\a b.jpg");
  assert.ok(types(model).includes("image-compress"));
  const missing = superPanelModel({ kind: "text", text: "C:\\missing.txt" }, { pathExists: () => false });
  assert.equal(missing?.subject, "text");
});
