import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isAppIndexChange, watchAppIndexRoots, type AppIndexChange } from "../src/main/app-index-watcher";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(25);
  }
  return predicate();
}

test("app index watcher fires once after a burst of new shortcuts", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-watch-"));
  const changes: AppIndexChange[] = [];
  const stop = watchAppIndexRoots((change) => changes.push(change), 200, [
    { path: root, startMenu: true },
    path.join(root, "missing"),
  ]);
  try {
    await sleep(100);
    mkdirSync(path.join(root, "NewApp"));
    writeFileSync(path.join(root, "NewApp", "NewApp.lnk"), "x");
    writeFileSync(path.join(root, "NewApp", "Uninstall.lnk"), "x");
    assert.equal(await waitFor(() => changes.length > 0), true, "watcher should see the burst");
    await sleep(250);
    assert.deepEqual(changes, [{ startMenu: true }]);
  } finally {
    stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("app index watcher ignores non-launchable files on the desktop", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-watch-"));
  mkdirSync(path.join(root, "project"));
  let calls = 0;
  const stop = watchAppIndexRoots(() => (calls += 1), 150, [{ path: root, startMenu: false }]);
  try {
    await sleep(100);
    writeFileSync(path.join(root, "project", "main.py"), "x");
    writeFileSync(path.join(root, "screenshot.png"), "x");
    await sleep(450);
    assert.equal(calls, 0);
    writeFileSync(path.join(root, "Tool.lnk"), "x");
    assert.equal(await waitFor(() => calls === 1), true, "watcher should see the new shortcut");
    await sleep(250);
    assert.equal(calls, 1);
  } finally {
    stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("isAppIndexChange accepts launchable types and Start Menu folders only", () => {
  assert.equal(isAppIndexChange("App\\App.lnk", false), true);
  assert.equal(isAppIndexChange("tool.EXE", false), true);
  assert.equal(isAppIndexChange("site.url", false), true);
  assert.equal(isAppIndexChange("notes.txt", false), false);
  assert.equal(isAppIndexChange("project\\src", false), false);
  assert.equal(isAppIndexChange("Some Vendor", true), true);
  assert.equal(isAppIndexChange("readme.txt", true), false);
  assert.equal(isAppIndexChange(null, false), true);
});

test("isAppIndexChange ignores content-only changes that cannot alter the app index", () => {
  // Reading an .exe (icon extraction, antivirus) surfaces as a change event on
  // NTFS; re-scanning the whole desktop for it caused constant rebuilds.
  assert.equal(isAppIndexChange("project\\tool.exe", false, "change"), false);
  assert.equal(isAppIndexChange("site.url", false, "change"), false);
  assert.equal(isAppIndexChange("Some Vendor", true, "change"), false);
  assert.equal(isAppIndexChange("App.lnk", false, "change"), true);
  assert.equal(isAppIndexChange("project\\tool.exe", false, "rename"), true);
  assert.equal(isAppIndexChange("App.lnk", false, "rename"), true);
  assert.equal(isAppIndexChange("App.lnk", true, "rename"), true);
});

test("isAppIndexChange ignores files inside skipped dependency directories", () => {
  assert.equal(isAppIndexChange("project\\.venv\\Scripts\\python.exe", false, "rename"), false);
  assert.equal(isAppIndexChange("project\\venv\\Scripts\\tool.exe", false, "rename"), false);
  assert.equal(isAppIndexChange("project\\node_modules\\.bin\\tool.cmd", false, "rename"), false);
  assert.equal(isAppIndexChange("project\\Tools\\tool.exe", false, "rename"), true);
});

test("app index watcher ignores in-place executable changes and skipped directories", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-watch-"));
  writeFileSync(path.join(root, "Tool.exe"), "v1");
  mkdirSync(path.join(root, "venv"));
  let calls = 0;
  const stop = watchAppIndexRoots(() => (calls += 1), 150, [{ path: root, startMenu: false }]);
  try {
    await sleep(100);
    writeFileSync(path.join(root, "Tool.exe"), "v2");
    writeFileSync(path.join(root, "venv", "Tool.lnk"), "x");
    await sleep(450);
    assert.equal(calls, 0);
    writeFileSync(path.join(root, "App.lnk"), "x");
    assert.equal(await waitFor(() => calls === 1), true, "watcher should see App.lnk");
    await sleep(250);
    assert.equal(calls, 1);
  } finally {
    stop();
    rmSync(root, { recursive: true, force: true });
  }
});
