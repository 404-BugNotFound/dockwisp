import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// 设置页改版（方向 A）的结构与保存契约测试：不启动 Electron，直接读源码。
// 覆盖 implementation-plan.md 第 5 节的自动测试 1–3。
const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

interface SettingIndexEntry {
  key: string | null;
  selector: string;
  page: string;
  title: string;
  keywords: string[];
}

const html = read("src/renderer/launcher/index.html");
const appSource = read("src/renderer/launcher/app.js");
const indexSource = read("src/renderer/launcher/settings-index.js");
const settingsSource = read("src/main/settings.ts");

/** 没有设置页控件的设置键及原因（见 temp/settings-redesign/inventory.md 第 4 节）。 */
const NO_CONTROL_REASONS: Record<string, string> = {
  pluginDirectories: "由插件页的「添加插件目录」/ api.addPluginDirectory 写入，不在设置页露出",
  pinnedMatches: "由启动器搜索结果右键「固定」写入",
  launcherPosition: "由拖动启动器窗口写入；#reset-position 只是清除动作",
  lanReceiveDirectory: "在局域网互传工具窗口内设置",
  colorCopyFormat: "在取色器工具窗口内设置（另一会话负责）",
};

function loadIndex(): SettingIndexEntry[] {
  const sandbox: { DOCKWISP_SETTINGS_INDEX?: SettingIndexEntry[] } = {};
  const moduleStub: { exports?: unknown } = {};
  new Function("module", "window", indexSource)(moduleStub, sandbox);
  const entries = sandbox.DOCKWISP_SETTINGS_INDEX;
  assert.ok(Array.isArray(entries), "settings-index.js 应暴露 DOCKWISP_SETTINGS_INDEX");
  return entries;
}

/** 从 DEFAULT_SETTINGS 源码提取设置键；translation 这类嵌套对象展开为点路径。 */
function defaultSettingKeys(): { topLevel: string[]; leafPaths: string[] } {
  const start = settingsSource.indexOf("export const DEFAULT_SETTINGS");
  assert.ok(start >= 0, "src/main/settings.ts 里应有 DEFAULT_SETTINGS");
  const end = settingsSource.indexOf("\n};", start);
  assert.ok(end > start, "DEFAULT_SETTINGS 应有结束大括号");
  const block = settingsSource.slice(start, end);
  const topLevel: string[] = [];
  const leafPaths: string[] = [];
  let currentTop = "";
  let nested: string[] = [];
  const flush = () => {
    if (!currentTop) return;
    if (nested.length > 0) {
      for (const key of nested) leafPaths.push(`${currentTop}.${key}`);
    } else {
      leafPaths.push(currentTop);
    }
    nested = [];
  };
  for (const line of block.split(/\r?\n/)) {
    const top = /^  ([A-Za-z0-9_]+):/.exec(line);
    if (top) {
      flush();
      currentTop = top[1];
      topLevel.push(currentTop);
      continue;
    }
    const inner = /^    ([A-Za-z0-9_]+):/.exec(line);
    if (inner && currentTop) nested.push(inner[1]);
  }
  flush();
  return { topLevel, leafPaths };
}

function pagesFromHtml(): Map<string, string> {
  const pages = new Map<string, string>();
  const pattern = /<section\b[^>]*data-settings-page="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g;
  for (const match of html.matchAll(pattern)) {
    pages.set(match[1], match[2]);
  }
  return pages;
}

function navPages(): string[] {
  const pages: string[] = [];
  for (const tag of html.matchAll(/<button\b[^>]*\bclass="[^"]*\bnav-item\b[^"]*"[^>]*>/g)) {
    const page = /\bdata-page="([^"]+)"/.exec(tag[0]);
    if (page) pages.push(page[1]);
  }
  return pages;
}

function elementTagById(source: string, id: string): string | null {
  const pattern = new RegExp(`<([a-zA-Z0-9-]+)\\b[^>]*\\bid="${id}"`);
  const match = pattern.exec(source);
  return match ? match[1].toLowerCase() : null;
}

test("每个设置键都有对应控件（白名单写明原因）", () => {
  const { topLevel, leafPaths } = defaultSettingKeys();
  for (const key of Object.keys(NO_CONTROL_REASONS)) {
    assert.ok(topLevel.includes(key), `白名单里的 ${key} 仍是 DEFAULT_SETTINGS 的键，原因：${NO_CONTROL_REASONS[key]}`);
  }
  const whitelisted = new Set(Object.keys(NO_CONTROL_REASONS));
  const entries = loadIndex();
  const covered = new Set(entries.map((entry) => entry.key).filter((key): key is string => Boolean(key)));
  const expected = leafPaths.filter((keyPath) => !whitelisted.has(keyPath.split(".")[0]));
  const missing = expected.filter((keyPath) => !covered.has(keyPath));
  assert.deepEqual(missing, [], `索引表缺少设置键：${missing.join(", ")}`);

  // 反向检查：索引里的设置键必须真实存在，防止拼错或遗留旧键。
  const known = new Set(leafPaths);
  const unknown = [...covered].filter((key) => !known.has(key));
  assert.deepEqual(unknown, [], `索引表包含未知设置键：${unknown.join(", ")}`);

  for (const entry of entries) {
    assert.ok(entry.title.trim().length > 0, `${entry.selector} 应有标题`);
    assert.ok(entry.keywords.length > 0, `${entry.selector} 应有关键字`);
    assert.ok(
      elementTagById(html, entry.selector.slice(1)) !== null,
      `索引条目 ${entry.selector}（${entry.title}）在 index.html 中存在`,
    );
  }
});

test("每个控件都属于一个分类页，且分类页都在导航里", () => {
  const pages = pagesFromHtml();
  const nav = new Set(navPages());
  assert.equal(nav.size, 12, "侧栏应有 12 个分类入口");
  assert.deepEqual([...pages.keys()].filter((page) => !nav.has(page)), [], "每个分类页都有侧栏入口");
  assert.deepEqual([...nav].filter((page) => !pages.has(page)), [], "每个侧栏入口都有对应页面");

  const entries = loadIndex();
  for (const entry of entries) {
    const id = entry.selector.slice(1);
    assert.ok(elementTagById(html, id), `索引条目 ${entry.title} 的 ${entry.selector} 在 index.html 中存在`);
    const pageBody = pages.get(entry.page);
    assert.ok(pageBody, `索引条目 ${entry.title} 的页面 ${entry.page} 存在`);
    assert.ok(
      elementTagById(pageBody, id),
      `${entry.selector}（${entry.title}）应位于 ${entry.page} 页内`,
    );
    const occurrences = [...html.matchAll(new RegExp(`\\bid="${id}"`, "g"))].length;
    assert.equal(occurrences, 1, `${entry.selector} 在 index.html 中只出现一次`);
  }

  // 设置窗口内的表单控件（标题栏「完成」按钮除外）都必须落在某个分类页里。
  const settingsStart = html.indexOf('<section id="settings"');
  assert.ok(settingsStart >= 0, "index.html 应有 #settings 设置窗口");
  const settingsHtml = html.slice(settingsStart);
  const pagesHtml = [...pages.values()].join("\n");
  const controls = [...settingsHtml.matchAll(/<(input|select|textarea|button)\b[^>]*\bid="([^"]+)"/g)]
    .map((match) => ({ tag: match[1], id: match[2] }));
  const outside = controls.filter(({ id }) => id !== "settings-back" && !elementTagById(pagesHtml, id));
  assert.deepEqual(outside, [], "设置窗口内的控件都位于某个分类页");
});

const EXPECTED_SAVE_PATCHES: Record<string, { element: { value?: string; checked?: boolean }; patch: unknown }> = {
  "#hotkey": { element: { value: "Ctrl+Space" }, patch: { hotkey: "Ctrl+Space" } },
  "#screenshot-hotkey": { element: { value: "Alt+A" }, patch: { screenshotHotkey: "Alt+A" } },
  "#topmost-hotkey": { element: { value: "Ctrl+Shift+T" }, patch: { topmostHotkey: "Ctrl+Shift+T" } },
  "#launch-at-login": { element: { checked: true }, patch: { launchAtLogin: true } },
  "#translation-enabled": { element: { checked: false }, patch: { translationEnabled: false } },
  "#long-press": { element: { value: "750" }, patch: { longPressMs: 750 } },
  "#translation-provider": { element: { value: "libretranslate" }, patch: { translation: { provider: "libretranslate" } } },
  "#translation-endpoint": {
    element: { value: "https://translate.example.test/translate" },
    patch: { translation: { endpoint: "https://translate.example.test/translate" } },
  },
  "#translation-key": { element: { value: "test-api-key" }, patch: { translation: { apiKey: "test-api-key" } } },
  "#record-quality": { element: { value: "ultra" }, patch: { recordQuality: "ultra" } },
  "#ffmpeg-path": { element: { value: "C:\\ffmpeg\\bin\\ffmpeg.exe" }, patch: { ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe" } },
  "#clipboard-enabled": { element: { checked: false }, patch: { clipboardEnabled: false } },
  "#clipboard-hotkey": { element: { value: "Alt+C" }, patch: { clipboardHotkey: "Alt+C" } },
  "#super-panel-hotkey": { element: { value: "Alt+P" }, patch: { superPanelHotkey: "Alt+P" } },
  "#right-long-press": { element: { checked: true }, patch: { rightLongPressSuperPanel: true } },
  "#right-long-press-ms": { element: { value: "3000" }, patch: { rightLongPressMs: 3000 } },
  "#process-blacklist": {
    element: { value: " game.exe \r\n\r\nfoo.exe\n" },
    patch: { processBlacklist: ["game.exe", "foo.exe"] },
  },
};

function settingFieldEntries(): [string, (el: { value: string; checked: boolean }) => unknown][] {
  const start = appSource.indexOf("const settingFields = [");
  assert.ok(start >= 0, "app.js 里应有 settingFields 映射表");
  const end = appSource.indexOf("\n];", start);
  assert.ok(end > start, "settingFields 应有结束标记");
  const literal = appSource.slice(appSource.indexOf("[", start), end + 2);
  return new Function(`return ${literal}`)() as [string, (el: { value: string; checked: boolean }) => unknown][];
}

test("改值后发出的保存内容与改版前一致", () => {
  const entries = settingFieldEntries();
  assert.deepEqual(
    entries.map(([selector]) => selector).sort(),
    Object.keys(EXPECTED_SAVE_PATCHES).sort(),
    "settingFields 的控件集合与改版前一致",
  );
  for (const [selector, toPatch] of entries) {
    const expected = EXPECTED_SAVE_PATCHES[selector];
    const element = { value: expected.element.value ?? "", checked: expected.element.checked ?? false };
    assert.deepEqual(toPatch(element), expected.patch, `${selector} 的保存内容应与改版前一致`);
    assert.ok(elementTagById(html, selector.slice(1)), `${selector} 在 index.html 中存在`);
  }

  // 不走 settingFields 的控件仍保留原保存入口，元素类型与 data-* 不变。
  assert.equal(elementTagById(html, "theme-choices"), "div");
  assert.equal(elementTagById(html, "window-drag-choices"), "div");
  assert.equal(elementTagById(html, "panel-transparency"), "input");
  assert.equal(elementTagById(html, "content-drop-zone"), "div");
  assert.equal(elementTagById(html, "settings-status"), "pre");
  assert.equal(elementTagById(html, "update-current"), "small");
  assert.equal(elementTagById(html, "translation-key"), "input");
  assert.equal(elementTagById(html, "process-blacklist"), "textarea");
  assert.equal(elementTagById(html, "translation-provider"), "select");
  for (const choice of ["system", "light", "dark"]) {
    assert.match(html, new RegExp(`data-theme-choice="${choice}" aria-pressed="(true|false)"`));
  }
  for (const choice of ["enabled", "disabled"]) {
    assert.match(html, new RegExp(`data-drag-choice="${choice}" aria-pressed="(true|false)"`));
  }
  assert.match(appSource, /api\.updateSettings\(\{ theme \}\)/);
  assert.match(appSource, /api\.updateSettings\(\{ windowDragEnabled: enabled \}\)/);
  assert.match(appSource, /api\.updateSettings\(\{ panelTransparency \}\)/);
  assert.match(appSource, /api\.updateSettings\(\{ resetWebShortcuts: true \}\)/);
  assert.match(appSource, /api\.updateSettings\(\{ \[key\]: next \}\)/);
  assert.match(appSource, /api\.updateSettings\(patch\)/);
});

function pageAliases(): Record<string, string> {
  const match = /const SETTINGS_PAGE_ALIASES = \{([\s\S]*?)\};/.exec(appSource);
  assert.ok(match, "app.js 里应有 SETTINGS_PAGE_ALIASES");
  const aliases: Record<string, string> = {};
  for (const entry of match[1].matchAll(/([A-Za-z0-9_]+):\s*"([^"]+)"/g)) {
    aliases[entry[1]] = entry[2];
  }
  return aliases;
}

test("导航与外部入口映射到分类页", () => {
  const aliases = pageAliases();
  assert.equal(aliases.settings, "general", "搜索「设置」入口落到通用页");
  assert.equal(aliases.plugins, "plugins", "搜索「插件」入口落到插件页");
  assert.equal(aliases.toggles, "toggles");
  const pages = pagesFromHtml();
  const nav = navPages();
  for (const page of nav) {
    assert.equal(aliases[page], page, `导航页 ${page} 能通过 showHubPage 打开`);
  }
  const targets = [...html.matchAll(/data-goto-page="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(targets.length >= 2, "功能页应有跳转到快捷键页的链接");
  for (const target of targets) {
    assert.ok(pages.has(target), `跳转链接目标 ${target} 是分类页`);
    assert.ok(nav.includes(target), `跳转链接目标 ${target} 在导航里`);
  }
});
