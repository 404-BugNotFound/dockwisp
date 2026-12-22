import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { shouldRecordUsage, UsageStore } from "../src/main/usage-store";

const DAY_MS = 24 * 60 * 60 * 1000;

test("records uses and boosts by frequency and recency", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-usage-"));
  const store = new UsageStore(path.join(root, "usage.json"));
  const now = Date.now();
  store.record("app:a", now);
  store.record("app:a", now);
  store.record("app:a", now);
  // frequency = round(30 * log2(4)) = 60; recency (same day) = 40.
  assert.equal(store.boost("app:a", now), 100);
  assert.equal(store.boost("missing", now), 0);
});

test("recency decays with injected now", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-usage-"));
  const store = new UsageStore(path.join(root, "usage.json"));
  const base = Date.now();
  store.record("x", base); // count 1 -> frequency 30
  assert.equal(store.boost("x", base), 70); // 30 + 40 (<=1d)
  assert.equal(store.boost("x", base + 3 * DAY_MS), 50); // 30 + 20 (<=7d)
  assert.equal(store.boost("x", base + 15 * DAY_MS), 38); // 30 + 8 (<=30d)
  assert.equal(store.boost("x", base + 60 * DAY_MS), 30); // 30 + 0
});

test("caps the boost at 220", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-usage-"));
  const store = new UsageStore(path.join(root, "usage.json"));
  const now = Date.now();
  for (let index = 0; index < 100_000; index += 1) store.record("hot", now);
  assert.ok(store.boost("hot", now) <= 220);
  assert.equal(store.boost("hot", now), 220);
});

test("clear forgets everything", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-usage-"));
  const store = new UsageStore(path.join(root, "usage.json"));
  store.record("y");
  store.clear();
  assert.equal(store.boost("y"), 0);
});

test("persists across instances and caps entries at 1000", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-usage-"));
  const filePath = path.join(root, "usage.json");
  const store = new UsageStore(filePath);
  const base = Date.now();
  for (let index = 0; index < 1_200; index += 1) {
    store.record(`id:${index}`, base + index);
  }
  store.flush();
  const reopened = new UsageStore(filePath);
  // The 200 oldest entries were evicted; the newest survive.
  assert.equal(reopened.boost("id:0", base), 0);
  assert.ok(reopened.boost("id:1199", base + 1_199) > 0);
});

test("drops legacy file and transient window ids on upgrade", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-usage-legacy-"));
  const filePath = path.join(root, "usage.json");
  const now = Date.now();
  const fileId = `file:${"a".repeat(40)}`;
  writeFileSync(filePath, JSON.stringify({
    [fileId]: { count: 9, lastUsed: now },
    "window:123456": { count: 4, lastUsed: now },
    "topmost:987654": { count: 2, lastUsed: now },
    "app:kept": { count: 3, lastUsed: now },
  }));
  const store = new UsageStore(filePath);
  assert.equal(store.boost(fileId, now), 0);
  assert.equal(store.boost("window:123456", now), 0);
  assert.equal(store.boost("topmost:987654", now), 0);
  assert.ok(store.boost("app:kept", now) > 0);
  store.record(fileId, now);
  store.record("window:123456", now);
  store.flush();
  const persisted = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(persisted), ["app:kept"]);
});

test("records only completed successful actions", () => {
  assert.equal(shouldRecordUsage({ kind: "app" }, true), true);
  assert.equal(shouldRecordUsage({ kind: "app" }, { ok: false }), false);
  assert.equal(shouldRecordUsage({ kind: "app" }, { removed: "app:gone" }), false);
  assert.equal(shouldRecordUsage({ kind: "builtin", action: "port-kill" }, { ok: true, armed: true }), false);
  assert.equal(shouldRecordUsage({ kind: "builtin", action: "info" }, true), false);
  assert.equal(shouldRecordUsage({ kind: "builtin", action: "clipboard-paste" }, { ok: true }), false);
  assert.equal(shouldRecordUsage({ kind: "file" }, true), false);
  assert.equal(shouldRecordUsage({ kind: "builtin", action: "focus-window" }, true), false);
  assert.equal(shouldRecordUsage({ kind: "builtin", action: "copy" }, false), false);
});

test("system commands propagate cancellation and launch failure to usage tracking", () => {
  const source = readFileSync(path.join(process.cwd(), "src/main/index.ts"), "utf8");
  assert.match(source, /runSystemCommand = async \(commandId: string\): Promise<boolean>/);
  assert.match(source, /if \(result\.response !== 1\) return false/);
  assert.match(source, /if \(match\.action === "system"\) \{\s*return runSystemCommand/);
});
