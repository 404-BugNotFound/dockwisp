import assert from "node:assert/strict";
import test from "node:test";
import { scoreSystemCommand } from "../src/core/system-commands";

const commandPrompt = {
  title: "终端（命令提示符）",
  keywords: ["终端", "命令提示符", "cmd", "terminal"],
  aliases: ["命令提示符", "Command Prompt"],
};

const windowsTerminal = {
  title: "Windows 终端",
  keywords: ["windows terminal", "wt", "终端"],
  aliases: ["终端", "Terminal", "Windows Terminal"],
};

test("exact Start Menu alias outranks an exact search keyword", () => {
  const wt = scoreSystemCommand(windowsTerminal, "终端", "终端");
  const cmd = scoreSystemCommand(commandPrompt, "终端", "终端");
  assert.equal(wt, 1_320);
  assert.equal(cmd, 1_250);
  assert.ok(wt > cmd);
});

test("exact title outranks exact alias", () => {
  assert.equal(scoreSystemCommand(windowsTerminal, "Windows 终端", "windows 终端"), 1_350);
  assert.equal(scoreSystemCommand(windowsTerminal, "terminal", "terminal"), 1_320);
});

test("ASCII keywords stay prefix-only while Chinese keywords match anywhere", () => {
  assert.equal(scoreSystemCommand(windowsTerminal, "wi", "wi"), 1_150);
  assert.equal(scoreSystemCommand(windowsTerminal, "终端", "终端"), 1_320);
  assert.equal(scoreSystemCommand(commandPrompt, "prompt", "prompt"), -1);
});
