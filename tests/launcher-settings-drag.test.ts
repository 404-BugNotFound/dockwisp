import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// 只有「本地内容」页打开时窗口不能因为失焦或窗口外点击而隐藏，否则从
// 资源管理器 / 桌面开始拖动 exe 或快捷方式时拖放目标会消失；其他设置页
// 保持原来的失焦即收起。直接读源码验证接线，不启动 Electron。
const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const preloadSource = read("src/preload/launcher.ts");
const appSource = read("src/renderer/launcher/app.js");
const htmlSource = read("src/renderer/launcher/index.html");
const mainSource = read("src/main/index.ts");

const SETTINGS_PAGES = [
  "general",
  "hotkeys",
  "translation",
  "clipboard",
  "record",
  "content",
  "phrases",
  "web",
  "bindings",
  "plugins",
  "toggles",
  "about",
];

/** 截取具名函数（含 async）的完整源码；函数体内的花括号按配对计数。 */
function functionSource(source: string, name: string): string {
  const pattern = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const match = pattern.exec(source);
  assert.ok(match, `应找到函数 ${name}`);
  const open = source.indexOf("{", match.index + match[0].length);
  assert.ok(open >= 0, `${name} 应有函数体`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(match.index, index + 1);
    }
  }
  assert.fail(`${name} 的函数体没有闭合`);
}

function pageAliases(): Record<string, string> {
  const match = /const SETTINGS_PAGE_ALIASES = \{([\s\S]*?)\};/.exec(appSource);
  assert.ok(match, "app.js 里应有 SETTINGS_PAGE_ALIASES");
  const aliases: Record<string, string> = {};
  for (const entry of match[1].matchAll(/([A-Za-z0-9_]+):\s*"([^"]+)"/g)) {
    aliases[entry[1]] = entry[2];
  }
  return aliases;
}

function navPageIds(): string[] {
  return [...htmlSource.matchAll(/<button\b[^>]*\bclass="[^"]*\bnav-item\b[^"]*"[^>]*>/g)]
    .map((tag) => /\bdata-page="([^"]+)"/.exec(tag[0])?.[1])
    .filter((page): page is string => Boolean(page));
}

test("preload 暴露 setSettingsKeepOpen 并发送本地内容页保持状态", () => {
  assert.match(
    preloadSource,
    /setSettingsKeepOpen:\s*\(keepOpen:\s*boolean\)\s*=>\s*ipcRenderer\.send\("launcher:set-settings-keep-open",\s*keepOpen\)/,
    "window.dockwisp.setSettingsKeepOpen 应发送 launcher:set-settings-keep-open",
  );
});

test("只有 content 页 keepOpen 为 true，其余 11 个分类页为 false", () => {
  const ids = navPageIds();
  assert.deepEqual([...ids].sort(), [...SETTINGS_PAGES].sort(), "侧栏应有 12 个分类页且 id 与预期一致");
  const aliases = pageAliases();
  for (const page of SETTINGS_PAGES) {
    const next = aliases[page] || "general";
    assert.equal(next, page, `分类页 ${page} 规范化后仍是自身`);
    assert.equal(next === "content", page === "content", `只有 content 页 keepOpen 为 true（${page}）`);
  }

  const showSource = functionSource(appSource, "showHubPage");
  const normalized = /const next = SETTINGS_PAGE_ALIASES\[page\] \|\| "general";/.exec(showSource);
  assert.ok(normalized, "showHubPage 应先把页面 id 规范化到 next");
  const notify = /api\.setSettingsKeepOpen\?\.\(next === "content"\)/.exec(showSource);
  assert.ok(notify, "showHubPage 应按 next === \"content\" 更新 keepOpen");
  assert.ok(notify.index > normalized.index, "切换分类页时用规范化后的 next 判断");
  assert.ok(
    notify.index < showSource.indexOf("for (const button of document.querySelectorAll(\".nav-item[data-page]\"))"),
    "应在切换分类页的开头更新 keepOpen",
  );

  // 每次切换分类页都会经过 showHubPage。
  assert.match(
    appSource,
    /button\.addEventListener\("click", \(\) => showHubPage\(button\.dataset\.page\)\)/,
  );
  assert.match(
    appSource,
    /button\.addEventListener\("click", \(\) => showHubPage\(button\.dataset\.gotoPage\)\)/,
  );
});

test("打开设置页按目标页立即设置，关闭设置页恢复失焦隐藏", () => {
  const openSource = functionSource(appSource, "openSettings");
  const notifyOpen =
    /api\.setSettingsKeepOpen\?\.\(\(SETTINGS_PAGE_ALIASES\[page\] \|\| "general"\) === "content"\)/.exec(
      openSource,
    );
  assert.ok(notifyOpen, "openSettings 开头应按目标页设置 keepOpen");
  const firstAwait = openSource.indexOf("await ");
  assert.ok(firstAwait > notifyOpen.index, "keepOpen 必须在异步加载设置之前发送，避免加载期间失焦收起");
  const showPanel = openSource.indexOf("settingsPanel.hidden = false");
  assert.ok(showPanel > notifyOpen.index, "进入设置页前就应设置好保持状态");

  const closeSource = functionSource(appSource, "closeSettings");
  assert.match(closeSource, /api\.setSettingsKeepOpen\?\.\(false\)/, "closeSettings 应恢复失焦隐藏");
  assert.match(closeSource, /settingsPanel\.hidden = true/, "closeSettings 应隐藏设置页");

  // 只有 closeSettings 能隐藏设置页；插件卡片、剪贴板快捷键等路径都复用它。
  const hiddenAssignments = [...appSource.matchAll(/settingsPanel\.hidden\s*=\s*true/g)];
  assert.equal(hiddenAssignments.length, 1, "隐藏设置页只应出现在 closeSettings 中");
});

test("主进程只接受来自启动器页面的本地内容页保持状态", () => {
  const handler =
    /ipcMain\.on\("launcher:set-settings-keep-open",\s*\(event,\s*keepOpen:\s*unknown\)\s*=>\s*\{([\s\S]*?)\n  \}\);/.exec(
      mainSource,
    );
  assert.ok(handler, "主进程应注册 ipcMain.on(\"launcher:set-settings-keep-open\")");
  const body = handler[1];
  assert.match(
    body,
    /!launcher\s*\|\|[\s\S]*?event\.sender\s*!==\s*launcher\.webContents/,
    "应校验 launcher 存在且 sender 是 launcher.webContents",
  );
  assert.match(body, /typeof\s+keepOpen\s*!==\s*"boolean"/, "只接受布尔值");
  assert.match(body, /launcherSettingsKeepOpen\s*=\s*keepOpen/, "布尔值写入 launcherSettingsKeepOpen");
});

test("本地内容页保持打开时失焦与窗口外点击都不会隐藏窗口", () => {
  assert.match(
    mainSource,
    /let\s+launcherDialogDepth\s*=\s*0;[\s\S]{0,200}?let\s+launcherSettingsKeepOpen\s*=\s*false;/,
    "launcherSettingsKeepOpen 应与 launcherDialogDepth 定义在一起并初始为 false",
  );
  assert.match(
    mainSource,
    /createLauncherWindow\(\(\)\s*=>\s*launcherDialogDepth\s*>\s*0\s*\|\|\s*launcherSettingsKeepOpen/,
    "keepOpenOnBlur 回调应包含 launcherSettingsKeepOpen",
  );

  const clickHandler = /helper\.on\("click",[\s\S]*?\n  \}\);/.exec(mainSource);
  assert.ok(clickHandler, "应保留 helper.on(\"click\") 全局点击兜底");
  const source = clickHandler[0];
  const guard =
    /if\s*\([\s\S]*?launcherDialogDepth\s*>\s*0[\s\S]*?launcherSettingsKeepOpen[\s\S]*?\)\s*(?:\{\s*)?return;/.exec(
      source,
    );
  assert.ok(guard, "全局点击兜底的提前返回条件应包含 launcherSettingsKeepOpen");
  const hideCall = source.indexOf("launcher.hide()");
  assert.ok(hideCall > guard.index, "提前返回应发生在 launcher.hide() 之前");
});

test("重建启动器时重置本地内容页保持状态", () => {
  assert.match(
    mainSource,
    /launcherSettingsKeepOpen\s*=\s*false;\s*launcher\s*=\s*buildLauncher\(remote\);/,
    "syncLauncherWithSession 重建 launcher 时应把 launcherSettingsKeepOpen 重置为 false",
  );
});

test("设置页可见时的拖放分支仍然添加应用并跳到本地内容页", () => {
  const dropHandler = /document\.addEventListener\("drop",\s*async\s*\(event\)\s*=>\s*\{([\s\S]*?)\n\}\);/.exec(
    appSource,
  );
  assert.ok(dropHandler, "应保留全局 drop 监听");
  const body = dropHandler[1];
  const settingsBranchStart = body.indexOf("if (!settingsPanel.hidden)");
  assert.ok(settingsBranchStart >= 0, "drop 处理应先判断设置页是否可见");
  const nextBranch = body.indexOf("\n  event.preventDefault();", settingsBranchStart);
  assert.ok(nextBranch > settingsBranchStart, "设置页分支之后应保留搜索框拖放分支");
  const branch = body.slice(settingsBranchStart, nextBranch);
  assert.match(branch, /event\.preventDefault\(\)/, "设置页分支应接管拖放");
  assert.match(branch, /api\.pathsForFiles\(files\)/, "应解析拖入文件的路径");
  assert.match(branch, /await api\.addPaths\(paths\)/, "应调用 api.addPaths 添加应用");
  assert.match(branch, /await loadCustomItems\(\)/, "添加后应刷新本地内容列表");
  assert.match(branch, /showHubPage\("content"\)/, "添加后应跳到本地内容页");
});
