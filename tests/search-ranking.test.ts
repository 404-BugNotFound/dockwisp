import assert from "node:assert/strict";
import test from "node:test";
import { rankSearchMatches } from "../src/core/search-ranking";
import type { AppMatch } from "../src/core/types";

const item = (id: string, title: string, score: number, pinned = false): AppMatch => ({
  id,
  kind: "app",
  title,
  subtitle: "应用程序",
  path: `C:\\${id}.exe`,
  score,
  pinned,
});

test("exact low-frequency result stays above fuzzy high-frequency result", () => {
  const ranked = rankSearchMatches(
    [item("fuzzy", "Fuzzy", 450), item("exact", "Exact", 1_200)],
    (id) => (id === "fuzzy" ? 220 : 0),
  );
  assert.deepEqual(ranked.map(({ id }) => id), ["exact", "fuzzy"]);
});

test("frequency promotes a result within the same relevance band", () => {
  const ranked = rankSearchMatches(
    [item("low", "Low", 1_000), item("high", "High", 990)],
    (id) => (id === "high" ? 100 : 0),
  );
  assert.deepEqual(ranked.map(({ id }) => id), ["high", "low"]);
});

test("recent use contributes through the same bounded usage score", () => {
  const ranked = rankSearchMatches(
    [item("old", "Old", 980), item("recent", "Recent", 980)],
    (id) => (id === "recent" ? 40 : 20),
  );
  assert.deepEqual(ranked.map(({ id }) => id), ["recent", "old"]);
});

test("explicit pin has priority over relevance and usage", () => {
  const ranked = rankSearchMatches(
    [item("exact", "Exact", 1_200), item("pin", "Pinned", 450, true)],
    (id) => (id === "exact" ? 220 : 0),
  );
  assert.equal(ranked[0]?.id, "pin");
});

test("no history preserves the default score ordering", () => {
  const ranked = rankSearchMatches(
    [item("lower", "Lower", 950), item("higher", "Higher", 1_000)],
    () => 0,
  );
  assert.deepEqual(ranked.map(({ id }) => id), ["higher", "lower"]);
});

test("an exact system command name stays above a keyword match with more usage", () => {
  const ranked = rankSearchMatches(
    [item("system:terminal", "终端（命令提示符）", 1_250), item("system:windows-terminal", "Windows 终端", 1_320)],
    (id) => (id === "system:terminal" ? 220 : 0),
  );
  assert.deepEqual(ranked.map(({ id }) => id), ["system:windows-terminal", "system:terminal"]);
});

test("an alias result uses the original match id usage", () => {
  const alias = item("app:vscode", "VS Code", 2_600);
  const other = item("app:visual", "Visual Tool", 2_600);
  const ranked = rankSearchMatches([other, alias], (id) => (id === "app:vscode" ? 70 : 0));
  assert.equal(ranked[0]?.id, "app:vscode");
});
