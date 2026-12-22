import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:net";

let pipeServer = null;
let pipeBytes = -1;
let pipeConnectedAt = 0;
let pipeEndedAt = 0;
let captureSentAt = 0;
let remoteSession = false;
const startedAt = Date.now();
const OVERALL_TIMEOUT_MS = 8_000;
const STRICT_SCREEN_CAPTURE = process.env.DOCKWISP_STRICT_SCREEN_CAPTURE === "1";

const child = spawn("native/bin/mouse-hook.exe", [], {
  cwd: process.cwd(),
  windowsHide: true,
  stdio: ["pipe", "pipe", "inherit"],
});
const lines = createInterface({ input: child.stdout });
const seen = new Set();
const timeout = setTimeout(() => {
  child.kill();
  console.error(`native helper smoke test timed out after ${OVERALL_TIMEOUT_MS} ms (seen=${[...seen].join(",")})`);
  process.exitCode = 1;
}, OVERALL_TIMEOUT_MS);

lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "ready") {
    seen.add("ready");
    child.stdin.write("hotkey 1 1\n");
    return;
  }
  if (message.type !== "response") return;
  if (message.id === "1" && message.ok) {
    seen.add("hotkey-on");
    child.stdin.write("selection 2\n");
  } else if (message.id === "2" && message.ok && typeof message.text === "string") {
    seen.add("selection");
    child.stdin.write("ping 3\n");
  } else if (message.id === "3" && message.ok) {
    seen.add("ping");
    child.stdin.write("seq 4\n");
  } else if (message.id === "4" && message.ok && Number.isInteger(message.sequence)) {
    seen.add("sequence");
    child.stdin.write("remote 5\n");
  } else if (message.id === "5" && message.ok && typeof message.remote === "boolean") {
    seen.add("remote");
    remoteSession = message.remote;
    // GDI capture of a small top-left rectangle streamed over a named pipe;
    // verify the helper delivers exactly 64*64 RGBA bytes.
    const pipeName = `dockwisp-test-${process.pid}`;
    const server = createServer((socket) => {
      pipeConnectedAt = Date.now();
      let received = 0;
      socket.on("data", (chunk) => {
        received += chunk.length;
      });
      socket.on("end", () => {
        pipeBytes = received;
        pipeEndedAt = Date.now();
      });
    });
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => {
      captureSentAt = Date.now();
      child.stdin.write(`capture 6 0 0 64 64 ${pipeName}\n`);
    });
    pipeServer = server;
  } else if (message.id === "6") {
    const respondedAt = Date.now();
    setTimeout(() => {
      if (message.ok && pipeBytes === 64 * 64 * 4) seen.add("capture");
      else if (
        !STRICT_SCREEN_CAPTURE &&
        remoteSession &&
        message.ok === false &&
        message.error === "bitblt-failed" &&
        pipeBytes === -1
      ) {
        // Some active RDP sessions expose a display but no readable GDI or
        // Chromium screen surface. The product reports both fallback errors;
        // require real pixels in CI with DOCKWISP_STRICT_SCREEN_CAPTURE=1.
        seen.add("capture");
        console.warn("native capture skipped: this RDP session exposes no screen surface");
      } else {
        console.error(
          `capture diagnostics: message=${JSON.stringify(message)} pipeBytes=${pipeBytes} ` +
            `expected=${64 * 64 * 4} captureMs=${respondedAt - captureSentAt} ` +
            `pipeConnectedMs=${pipeConnectedAt ? pipeConnectedAt - captureSentAt : "never"} ` +
            `pipeEndedMs=${pipeEndedAt ? pipeEndedAt - captureSentAt : "never"} ` +
            `sinceStartMs=${Date.now() - startedAt} overallTimeoutMs=${OVERALL_TIMEOUT_MS}`,
        );
      }
      pipeServer?.close();
      child.stdin.write("hotkey 7 0\n");
    }, 200);
  } else if (message.id === "7" && message.ok) {
    seen.add("hotkey-off");
    child.stdin.write("quit 8\n");
  } else if (message.id === "8" && message.ok) {
    seen.add("quit");
  }
});

child.on("exit", (code) => {
  clearTimeout(timeout);
  const expected = ["ready", "hotkey-on", "selection", "ping", "sequence", "remote", "capture", "hotkey-off", "quit"];
  const missing = expected.filter((item) => !seen.has(item));
  if (code !== 0 || missing.length) {
    console.error(`native helper failed (exit=${code}, missing=${missing.join(",")})`);
    process.exitCode = 1;
    return;
  }
  console.log("native helper smoke test passed");
});
