import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { watchAppIndexRoots } from "../src/main/app-index-watcher";

test("app index watcher fires once after a burst of new shortcuts", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-watch-"));
  let calls = 0;
  const stop = watchAppIndexRoots(() => (calls += 1), 200, [root, path.join(root, "missing")]);
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    mkdirSync(path.join(root, "NewApp"));
    writeFileSync(path.join(root, "NewApp", "NewApp.lnk"), "x");
    writeFileSync(path.join(root, "NewApp", "Uninstall.lnk"), "x");
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(calls, 1);
  } finally {
    stop();
    rmSync(root, { recursive: true, force: true });
  }
});
