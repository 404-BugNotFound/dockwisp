import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathExistsSoon } from "../src/main/path-probe";

test("pathExistsSoon answers asynchronously for existing and missing paths", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-probe-"));
  const file = path.join(root, "a.txt");
  writeFileSync(file, "x");
  assert.equal(await pathExistsSoon(file), true);
  assert.equal(await pathExistsSoon(root), true);
  assert.equal(await pathExistsSoon(path.join(root, "missing.txt")), false);
});

test("pathExistsSoon treats a hung check as missing", async () => {
  const started = Date.now();
  const hung = () => new Promise<never>(() => undefined);
  assert.equal(await pathExistsSoon("\\\\offline\\share\\a.txt", 30, hung), false);
  assert.ok(Date.now() - started < 1_000);
});
