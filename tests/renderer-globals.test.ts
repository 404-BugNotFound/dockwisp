import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// Renderer pages load plain scripts into the global scope their preload
// already populated through contextBridge.exposeInMainWorld. A top-level
// const/let/class/function with an exposed name throws "Identifier ... has
// already been declared" and stops the whole script (0.4.1: every tool window,
// the super panel included, rendered empty because of `const tool`).

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** Which page each preload is loaded with, and the main-process file that pairs them. */
const WINDOWS: { preload: string; pages: string[] | "tools"; owner: string }[] = [
  { preload: "launcher", pages: ["launcher/index.html"], owner: "windows.ts" },
  { preload: "tool", pages: "tools", owner: "tool-windows.ts" },
  { preload: "convert", pages: ["convert/index.html"], owner: "convert-controller.ts" },
  { preload: "diff", pages: ["diff/index.html"], owner: "diff-controller.ts" },
  { preload: "eyedropper", pages: ["eyedropper/index.html"], owner: "eyedropper-controller.ts" },
  { preload: "hosts", pages: ["hosts/index.html"], owner: "hosts-controller.ts" },
  { preload: "lan-transfer", pages: ["lan-transfer/index.html"], owner: "lan-transfer-controller.ts" },
  { preload: "longshot", pages: ["longshot/index.html"], owner: "long-capture.ts" },
  { preload: "pin", pages: ["pin/index.html"], owner: "pin-window.ts" },
  { preload: "preview", pages: ["preview/index.html"], owner: "preview-controller.ts" },
  { preload: "record-bar", pages: ["recorder/bar.html"], owner: "record-controller.ts" },
  { preload: "recorder", pages: ["recorder/index.html"], owner: "record-controller.ts" },
  { preload: "screenshot", pages: ["screenshot/index.html"], owner: "screenshot-controller.ts" },
  { preload: "translate-window", pages: ["translate-window/index.html"], owner: "translate-window-controller.ts" },
  { preload: "translation", pages: ["translation/index.html"], owner: "translation-controller.ts" },
  { preload: "video-editor", pages: ["video-editor/index.html"], owner: "video-editor-controller.ts" },
];
/** plugin.js runs third-party plugin pages without context isolation; none ship here. */
const PRELOADS_WITHOUT_PAGES = new Set(["plugin"]);
/** Pages loaded without a preload (borders) or served to a phone over HTTP. */
const PAGES_WITHOUT_PRELOAD = new Set(["longshot/border.html", "recorder/border.html", "lan-transfer/mobile.html"]);

function toolPages(): string[] {
  return readdirSync(path.join(root, "src/renderer/tools"))
    .filter((file) => file.endsWith(".html"))
    .map((file) => `tools/${file}`);
}

function pagesOf(entry: (typeof WINDOWS)[number]): string[] {
  return entry.pages === "tools" ? toolPages() : entry.pages;
}

function exposedNames(preload: string): string[] {
  const source = read(`src/preload/${preload}.ts`);
  return [...source.matchAll(/exposeInMainWorld\(\s*["'`]([\w$]+)["'`]/g)].map((match) => match[1]);
}

/** Scripts a page loads with <script src>, relative to src/renderer. */
function pageScripts(page: string): string[] {
  const html = read(`src/renderer/${page}`);
  return [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/g)].map((match) =>
    path.posix.join(path.posix.dirname(page), match[1]),
  );
}

/**
 * Names declared at the top level of a classic script. Project scripts keep
 * top-level statements at column 0 and indent everything nested, so a line
 * that starts a declaration at column 0 is top-level.
 */
function topLevelNames(script: string): { name: string; line: number }[] {
  const names: { name: string; line: number }[] = [];
  read(`src/renderer/${script}`)
    .split(/\r?\n/)
    .forEach((text, index) => {
      const line = index + 1;
      const declaration = /^(?:async\s+)?(?:function\*?|class)\s+([\w$]+)/.exec(text);
      if (declaration) {
        names.push({ name: declaration[1], line });
        return;
      }
      const variable = /^(?:const|let|var)\s+(.+)/.exec(text);
      if (!variable) return;
      const target = variable[1];
      const pattern = /^[{[]([^=]*)[}\]]/.exec(target);
      if (pattern) {
        for (const part of pattern[1].split(",")) {
          const name = /([\w$]+)\s*$/.exec(part.replace(/=.*$/, "").trim());
          if (name) names.push({ name: name[1], line });
        }
        return;
      }
      const simple = /^([\w$]+)/.exec(target);
      if (simple) names.push({ name: simple[1], line });
    });
  return names;
}

test("every preload and every page with scripts is paired in the table", () => {
  const referenced = new Set<string>();
  for (const file of readdirSync(path.join(root, "src/main")).filter((name) => name.endsWith(".ts"))) {
    for (const match of read(`src/main/${file}`).matchAll(/"preload",\s*"([\w-]+)\.js"/g)) referenced.add(match[1]);
  }
  const known = new Set([...WINDOWS.map((entry) => entry.preload), ...PRELOADS_WITHOUT_PAGES]);
  assert.deepEqual([...referenced].filter((name) => !known.has(name)), [], "preload missing from WINDOWS");

  const paired = new Set([...WINDOWS.flatMap(pagesOf), ...PAGES_WITHOUT_PRELOAD]);
  const pagesWithScripts: string[] = [];
  const walk = (dir: string) => {
    for (const item of readdirSync(path.join(root, "src/renderer", dir), { withFileTypes: true })) {
      const relative = dir ? `${dir}/${item.name}` : item.name;
      if (item.isDirectory()) walk(relative);
      else if (item.name.endsWith(".html") && /<script\b/.test(read(`src/renderer/${relative}`))) pagesWithScripts.push(relative);
    }
  };
  walk("");
  assert.deepEqual(pagesWithScripts.filter((page) => !paired.has(page)), [], "page missing from WINDOWS");
});

test("each table entry matches the main-process code that opens the window", () => {
  for (const entry of WINDOWS) {
    const owner = read(`src/main/${entry.owner}`);
    assert.match(owner, new RegExp(`"preload",\\s*"${entry.preload}\\.js"`), `${entry.owner} loads ${entry.preload}.js`);
    if (entry.pages === "tools") {
      assert.match(owner, /"renderer",\s*"tools",\s*`\$\{options\.page\}\.html`/);
      continue;
    }
    for (const page of entry.pages) {
      const [dir, file] = page.split("/");
      assert.match(owner, new RegExp(`"renderer",\\s*"${dir}",\\s*"${file.replace(".", "\\.")}"`), `${entry.owner} loads ${page}`);
    }
  }
});

test("page scripts do not redeclare names their preload exposes", () => {
  const conflicts: string[] = [];
  for (const entry of WINDOWS) {
    const exposed = new Set(exposedNames(entry.preload));
    assert.ok(exposed.size > 0, `${entry.preload}.ts exposes something`);
    for (const page of pagesOf(entry)) {
      for (const script of pageScripts(page)) {
        for (const { name, line } of topLevelNames(script)) {
          if (exposed.has(name)) conflicts.push(`${script}:${line} declares "${name}" exposed by preload/${entry.preload}.ts (${page})`);
        }
      }
    }
  }
  assert.deepEqual(conflicts, []);
});

test("scripts sharing one page do not declare the same top-level name twice", () => {
  const conflicts: string[] = [];
  for (const page of WINDOWS.flatMap(pagesOf)) {
    const seen = new Map<string, string>();
    for (const script of pageScripts(page)) {
      for (const { name, line } of topLevelNames(script)) {
        const first = seen.get(name);
        if (first && !first.startsWith(`${script}:`)) conflicts.push(`${page}: "${name}" in ${first} and ${script}:${line}`);
        else if (!first) seen.set(name, `${script}:${line}`);
      }
    }
  }
  assert.deepEqual(conflicts, []);
});

test("the scanner sees the names that broke 0.4.1 and ignores nested ones", () => {
  const names = topLevelNames("tools/common.js").map((item) => item.name);
  assert.ok(names.includes("$"));
  assert.ok(names.includes("applyTheme"));
  assert.ok(!names.includes("el"), "indented declarations are not top-level");
  assert.ok(pageScripts("tools/superpanel.html").includes("tools/common.js"));
  assert.deepEqual(exposedNames("tool"), ["tool"]);
});
