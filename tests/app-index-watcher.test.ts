import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isAppIndexChange, watchAppIndexRoots, type AppIndexChange } from "../src/main/app-index-watcher";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
    await sleep(800);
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
    await sleep(500);
    assert.equal(calls, 0);
    writeFileSync(path.join(root, "Tool.lnk"), "x");
    await sleep(500);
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
