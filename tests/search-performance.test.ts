import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  rendererSearchDiagnostic,
  SEARCH_VISIBLE_ROWS,
} from "../src/core/search-performance";

test("search serialisation limits icon work to the visible rows", () => {
  assert.equal(SEARCH_VISIBLE_ROWS, 8);
  const source = readFileSync(path.join(process.cwd(), "src/main/index.ts"), "utf8");
  assert.match(source, /matches\.map\(\(match, index\) =>/);
  assert.match(source, /match\.kind === "app" && index < SEARCH_VISIBLE_ROWS/);
  assert.doesNotMatch(source, /iconBudget/);
  assert.doesNotMatch(source, /await systemIconsReady/);
  assert.match(source, /void warmSystemIcons\(\)/);
});

test("renderer search diagnostics omit query and clipboard content", () => {
  const line = rendererSearchDiagnostic({
    stage: "search",
    inputToPaintMs: 83.7,
    ipcMs: 55.2,
    renderMs: 4.1,
    results: 36,
    query: "private search text",
    clipboard: "private clipboard text",
  });
  assert.equal(
    line,
    "renderer search inputToPaintMs=84 ipcMs=55 renderMs=4 results=36",
  );
  assert.equal(line?.includes("private"), false);
  assert.equal(rendererSearchDiagnostic({ stage: "unknown", ipcMs: 100 }), null);
});

test("launcher renders one visible chunk before deferring off-screen rows", () => {
  const source = readFileSync(
    path.join(process.cwd(), "src/renderer/launcher/app.js"),
    "utf8",
  );
  assert.match(source, /appendRenderedResults\(0, MAX_VISIBLE_ROWS\)/);
  assert.match(source, /requestAnimationFrame\(appendChunk\)/);
  assert.match(source, /token !== resultRenderToken/);
  assert.match(
    source,
    /if \(results\.children\.length >= startIndex\) appendRenderedResults\(startIndex\)/,
  );
  assert.match(source, /api\.onIndexUpdated\(\(\) => \{[\s\S]*?void runTypedSearch\(\)/);
});

test("renderer diagnostics are accepted only from the launcher", () => {
  const source = readFileSync(path.join(process.cwd(), "src/main/index.ts"), "utf8");
  assert.match(
    source,
    /ipcMain\.on\("launcher:search-diagnostic", \(event, raw: unknown\) => \{[\s\S]*?event\.sender !== launcher\.webContents/,
  );
});
