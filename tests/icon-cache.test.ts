import assert from "node:assert/strict";
import test from "node:test";
import {
  ICON_CACHE_VERSION,
  iconCacheKey,
  parseIconCache,
  serializeIconCache,
  trimIconCache,
} from "../src/core/icon-cache";

test("icon cache keys are stable, case-insensitive on the path and invalidate on file changes", () => {
  const base = { kind: "pe" as const, source: "C:\\Apps\\Tool.exe", mtimeMs: 1000.4, size: 4096 };
  const key = iconCacheKey(base);
  assert.match(key, /^[0-9a-f]{40}$/);
  assert.equal(iconCacheKey({ ...base, source: "c:\\apps\\tool.exe" }), key);
  assert.notEqual(iconCacheKey({ ...base, mtimeMs: 1001 }), key);
  assert.notEqual(iconCacheKey({ ...base, size: 4097 }), key);
  assert.notEqual(iconCacheKey({ ...base, iconIndex: 1 }), key);
  assert.notEqual(iconCacheKey({ ...base, kind: "ico" }), key);
});

test("icon cache survives a serialize/parse round trip", () => {
  const key = iconCacheKey({ kind: "image", source: "a.png", mtimeMs: 1, size: 2 });
  const url = "data:image/png;base64,AAAA";
  const parsed = parseIconCache(serializeIconCache(new Map([[key, url]])));
  assert.deepEqual([...parsed.entries()], [[key, url]]);
});

test("icon cache ignores corrupt, foreign-version and invalid entries", () => {
  assert.equal(parseIconCache("not json").size, 0);
  assert.equal(parseIconCache("null").size, 0);
  assert.equal(parseIconCache(JSON.stringify({ version: ICON_CACHE_VERSION + 1, entries: [] })).size, 0);
  const key = iconCacheKey({ kind: "pe", source: "x.exe", mtimeMs: 1, size: 2 });
  const raw = JSON.stringify({
    version: ICON_CACHE_VERSION,
    entries: [
      [key, "data:image/png;base64,AAAA"],
      ["not-a-key", "data:image/png;base64,AAAA"],
      [iconCacheKey({ kind: "pe", source: "y.exe", mtimeMs: 1, size: 2 }), "javascript:alert(1)"],
      "broken",
    ],
  });
  assert.deepEqual([...parseIconCache(raw).keys()], [key]);
});

test("icon cache trimming drops the oldest entries first", () => {
  const cache = new Map<string, string>();
  for (let index = 0; index < 5; index += 1) {
    const key = iconCacheKey({ kind: "pe", source: `app${index}.exe`, mtimeMs: 1, size: 1 });
    cache.set(key, `data:image/png;base64,${index}`);
  }
  trimIconCache(cache, 3);
  assert.equal(cache.size, 3);
  assert.deepEqual(
    [...cache.values()],
    ["data:image/png;base64,2", "data:image/png;base64,3", "data:image/png;base64,4"],
  );
});
