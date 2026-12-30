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
  void eyedropperSmoke()
    .then(() => console.log("native eyedropper smoke test passed (dry run)"))
    .then(() => blockedStdoutSmoke())
    .then(() => console.log("native eyedropper blocked-stdout test passed (dry run)"))
    .then(() => outputQueueSmoke())
    .then(() => console.log("native output queue trimming test passed (dry run)"))
    .then(() => swallowSmoke())
    .then(() => console.log("native eyedropper swallow timing test passed (dry run)"))
    .catch((error) => {
      console.error(`native eyedropper test failed: ${error.message}`);
      process.exitCode = 1;
    });
});

/**
 * M1: with nobody reading the helper's stdout (Electron busy), an eyedropper
 * end requested on the message thread, the way the hooks and the session
 * window request one, must still end the session, and the helper must keep
 * taking commands and exit on time. Dry run: no hooks, no cursor changes; the
 * `hold` start reads no pixels, so it works on an unreadable RDP screen too.
 */
async function blockedStdoutSmoke() {
  const FLOOD = 20_000; // ~600 KB of responses, far past the pipe buffer.
  const helper = spawn("native/bin/mouse-hook.exe", ["--dry-run"], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = new Promise((resolve) => helper.once("exit", (code) => resolve(code)));
  const lines = [];
  let partial = "";
  const onData = (chunk) => {
    const text = partial + chunk.toString("utf8");
    const parts = text.split("\n");
    partial = parts.pop();
    for (const part of parts) if (part.trim()) lines.push(JSON.parse(part));
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (label, match, ms = 5_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const found = lines.find(match);
      if (found) return found;
      await wait(20);
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  const flood = (prefix) => {
    let text = "";
    for (let index = 0; index < FLOOD; index += 1) text += `ping ${prefix}${index}\n`;
    helper.stdin.write(text);
  };
  try {
    helper.stdout.on("data", onData);
    await waitFor("ready", (m) => m.type === "ready");

    // Phase 1: stop reading, fill the pipe, then start and end a session.
    helper.stdout.off("data", onData);
    helper.stdout.pause();
    flood("a");
    helper.stdin.write("eyedropper s1 start 10 60000 41 hold\n");
    helper.stdin.write("eyedropper s2 simulate cancel\n");
    helper.stdin.write("ping after\n");
    await wait(800);
    if (helper.exitCode !== null) throw new Error(`helper died while stdout was blocked (${helper.exitCode})`);
    // Read again: everything, including the end, must arrive, in order.
    helper.stdout.on("data", onData);
    helper.stdout.resume();
    const after = await waitFor("ping after", (m) => m.type === "response" && m.id === "after", 10_000);
    const end = lines.find((m) => m.type === "eyedropper" && m.event === "end");
    if (!end || end.reason !== "cancel" || end.session !== 41) {
      throw new Error(`expected end cancel for session 41, got ${JSON.stringify(end)}`);
    }
    const startIndex = lines.findIndex((m) => m.type === "response" && m.id === "s1");
    const started = lines[startIndex];
    if (!started?.ok || started.session !== 41 || started.dryRun !== true || started.cursor !== false) {
      throw new Error(`unexpected start response ${JSON.stringify(started)}`);
    }
    const floodCount = lines.filter((m) => m.type === "response" && /^a\d+$/.test(String(m.id))).length;
    if (floodCount !== FLOOD) throw new Error(`lost responses: ${floodCount}/${FLOOD}`);
    if (lines.indexOf(end) < startIndex || lines.indexOf(after) < startIndex) {
      throw new Error("events out of order");
    }

    // Phase 2: blocked again with a session running; quit must still end the
    // session and the process within its 2 s output deadline.
    helper.stdout.off("data", onData);
    helper.stdout.pause();
    flood("b");
    helper.stdin.write("eyedropper s3 start 10 60000 42 hold\n");
    helper.stdin.write("quit q\n");
    const code = await Promise.race([exited, wait(6_000).then(() => "timeout")]);
    if (code === "timeout") throw new Error("helper hung on exit while stdout was blocked");
    if (code !== 0) throw new Error(`blocked helper exit ${code}`);
  } finally {
    if (helper.exitCode === null) helper.kill();
  }
}

/**
 * Eyedropper protocol in --dry-run: the helper installs no input hooks and
 * never touches the system cursors, so this checks start/stop, frames, the
 * inactivity timeout and the cleanup when stdin closes, nothing else.
 */
async function eyedropperSmoke() {
  const helper = spawn("native/bin/mouse-hook.exe", ["--dry-run"], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const output = createInterface({ input: helper.stdout });
  const waiters = [];
  const events = [];
  output.on("line", (line) => {
    const message = JSON.parse(line);
    events.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.match(message)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        // A message resolved through a waiter is consumed, not left in the
        // backlog where the next next() call would see it again.
        const index = events.indexOf(message);
        if (index >= 0) events.splice(index, 1);
        waiter.resolve(message);
        break;
      }
    }
  });
  const exited = new Promise((resolve) => helper.once("exit", (code) => resolve(code)));
  const next = (label, match, ms = 3_000) =>
    new Promise((resolve, reject) => {
      const found = events.find(match);
      if (found) {
        events.splice(events.indexOf(found), 1);
        resolve(found);
        return;
      }
      const waiter = { match, resolve, timer: setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), ms) };
      waiters.push(waiter);
    });
  const response = (id) => next(`response ${id}`, (m) => m.type === "response" && m.id === id);
  const ended = (label) => next(label, (m) => m.type === "eyedropper" && m.event === "end");
  try {
    const ready = await next("ready", (m) => m.type === "ready");
    if (ready.dryRun !== true) throw new Error("helper ignored --dry-run");

    helper.stdin.write("eyedropper 1 start 10 60000\n");
    const started = await response("1");
    if (!started.ok || started.cursor !== false || started.dryRun !== true || started.zoom !== 10) {
      throw new Error(`unexpected start response ${JSON.stringify(started)}`);
    }
    // A readable screen yields frames; an unreadable RDP surface ends the session.
    const first = await next("frame or end", (m) => m.type === "eyedropper" && (m.event === "frame" || m.event === "end"));
    let readable = first.event === "frame";
    if (readable) {
      if (first.size !== 15 || first.pixels.length !== 15 * 15 * 6 || ![first.r, first.g, first.b].every(Number.isInteger)) {
        throw new Error(`malformed frame ${JSON.stringify({ ...first, pixels: first.pixels.length })}`);
      }
      helper.stdin.write("eyedropper 2 stop\n");
      await response("2");
      const stopped = await ended("stop end");
      if (stopped.reason !== "stop") throw new Error(`stop ended with ${stopped.reason}`);
    } else if (first.reason !== "unreadable" || STRICT_SCREEN_CAPTURE) {
      throw new Error(`eyedropper ended early: ${first.reason}`);
    } else {
      console.warn("eyedropper frames skipped: this RDP session exposes no screen surface");
    }

    // No input arrives in a dry run, so a 1 s timeout must end the session.
    helper.stdin.write("eyedropper 3 start 5 1000\n");
    const second = await response("3");
    if (!second.ok || second.zoom !== 5) throw new Error(`unexpected start response ${JSON.stringify(second)}`);
    const timedOut = await ended("timeout end");
    const expectedReason = readable ? "timeout" : "unreadable";
    if (timedOut.reason !== expectedReason && timedOut.reason !== "timeout") {
      throw new Error(`timeout run ended with ${timedOut.reason}`);
    }

    // Electron going away (stdin closed) while active must still end it.
    helper.stdin.write("eyedropper 4 start 15 60000\n");
    const third = await response("4");
    if (!third.ok) throw new Error("third start failed");
    helper.stdin.end();
    const gone = await ended("exit end");
    if (readable && gone.reason !== "exit") throw new Error(`stdin close ended with ${gone.reason}`);
    const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("timeout"), 3_000))]);
    if (code !== 0) throw new Error(`dry-run helper exit ${code}`);
  } finally {
    if (helper.exitCode === null) helper.kill();
  }
}

/**
 * S2: input events (click, mouse, rclick, hotkey) are capped at 1024 and
 * dropped when they wait more than 3 s behind a stuck stdout; responses, pick
 * and end are never dropped. Dry run: synthetic events come from the
 * dry-run-only outputtest command.
 */
async function outputQueueSmoke() {
  const FLOOD = 20_000;
  const helper = spawn("native/bin/mouse-hook.exe", ["--dry-run"], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = new Promise((resolve) => helper.once("exit", (code) => resolve(code)));
  const lines = [];
  let partial = "";
  const onData = (chunk) => {
    const text = partial + chunk.toString("utf8");
    const parts = text.split("\n");
    partial = parts.pop();
    for (const part of parts) if (part.trim()) lines.push(JSON.parse(part));
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (label, match, ms = 10_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const found = lines.find(match);
      if (found) return found;
      await wait(20);
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  const flood = (prefix) => {
    let text = "";
    for (let index = 0; index < FLOOD; index += 1) text += `ping ${prefix}${index}\n`;
    helper.stdin.write(text);
  };
  try {
    helper.stdout.on("data", onData);
    await waitFor("ready", (m) => m.type === "ready");

    // Phase 1: 1500 clicks + one mouse/rclick/hotkey while stdout is blocked.
    // The cap keeps the newest 1024 input events and drops the oldest; pick,
    // end and responses stay.
    helper.stdout.off("data", onData);
    helper.stdout.pause();
    flood("f1-");
    helper.stdin.write("eyedropper s1 start 10 60000 7 hold\n");
    helper.stdin.write("outputtest cap-click click 1500 0\n");
    helper.stdin.write("outputtest cap-mouse mouse 1 2000\n");
    helper.stdin.write("outputtest cap-rclick rclick 1 2001\n");
    helper.stdin.write("outputtest cap-hotkey hotkey 1\n");
    helper.stdin.write("outputtest cap-pick pick 1 777\n");
    helper.stdin.write("eyedropper cap-stop stop 7\n");
    helper.stdin.write("ping cap-done\n");
    await wait(800);
    helper.stdout.on("data", onData);
    helper.stdout.resume();
    await waitFor("cap-done", (m) => m.type === "response" && m.id === "cap-done");

    // Phase 2: input events wait more than 3 s behind blocked stdout; they
    // must be dropped on write, while start/stop responses, pick and end
    // survive.
    helper.stdout.off("data", onData);
    helper.stdout.pause();
    flood("f2-");
    helper.stdin.write("eyedropper s2 start 10 60000 8 hold\n");
    helper.stdin.write("outputtest stale-click click 1 5000\n");
    helper.stdin.write("outputtest stale-mouse mouse 1 5001\n");
    helper.stdin.write("outputtest stale-rclick rclick 1 5002\n");
    helper.stdin.write("outputtest stale-hotkey hotkey 1\n");
    helper.stdin.write("outputtest stale-pick pick 1 888\n");
    helper.stdin.write("eyedropper stale-stop stop 8\n");
    helper.stdin.write("ping stale-done\n");
    await wait(4_500);
    helper.stdout.on("data", onData);
    helper.stdout.resume();
    await waitFor("stale-done", (m) => m.type === "response" && m.id === "stale-done");

    const inputTypes = new Set(["click", "mouse", "rclick", "hotkey"]);
    const inputs = lines.filter((m) => inputTypes.has(m.type));
    if (inputs.length !== 1024) {
      throw new Error(`expected 1024 kept input events, got ${inputs.length}`);
    }
    const clicks = inputs.filter((m) => m.type === "click");
    if (clicks.length !== 1021 || clicks[0].x !== 479 || clicks[clicks.length - 1].x !== 1499) {
      throw new Error(
        `unexpected capped clicks: count=${clicks.length} first=${clicks[0]?.x} last=${clicks[clicks.length - 1]?.x}`,
      );
    }
    for (let index = 0; index < clicks.length; index += 1) {
      if (clicks[index].x !== 479 + index) {
        throw new Error(`click order broken at ${index}: ${clicks[index].x}`);
      }
    }
    const mouse = inputs.filter((m) => m.type === "mouse");
    const rclick = inputs.filter((m) => m.type === "rclick");
    const hotkey = inputs.filter((m) => m.type === "hotkey");
    if (mouse.length !== 1 || mouse[0].x !== 2000 || rclick.length !== 1 || rclick[0].x !== 2001 || hotkey.length !== 1) {
      throw new Error(
        `unexpected capped kinds: mouse=${JSON.stringify(mouse)} rclick=${JSON.stringify(rclick)} hotkey=${hotkey.length}`,
      );
    }
    if (inputs.some((m) => m.type !== "hotkey" && m.x >= 5000)) {
      throw new Error("stale input event was written after waiting more than 3 s");
    }
    const responseIds = [
      "s1",
      "cap-click",
      "cap-mouse",
      "cap-rclick",
      "cap-hotkey",
      "cap-pick",
      "cap-stop",
      "cap-done",
      "s2",
      "stale-click",
      "stale-mouse",
      "stale-rclick",
      "stale-hotkey",
      "stale-pick",
      "stale-stop",
      "stale-done",
    ];
    for (const id of responseIds) {
      if (!lines.some((m) => m.type === "response" && m.id === id)) {
        throw new Error(`missing response ${id}`);
      }
    }
    const picks = lines.filter((m) => m.type === "eyedropper" && m.event === "pick");
    const ends = lines.filter((m) => m.type === "eyedropper" && m.event === "end");
    if (picks.length !== 2 || picks[0].x !== 777 || picks[1].x !== 888) {
      throw new Error(`pick events dropped: ${JSON.stringify(picks)}`);
    }
    if (ends.length !== 2 || ends[0].session !== 7 || ends[1].session !== 8) {
      throw new Error(`end events dropped: ${JSON.stringify(ends)}`);
    }
    for (const prefix of ["f1-", "f2-"]) {
      const count = lines.filter((m) => m.type === "response" && String(m.id).startsWith(prefix)).length;
      if (count !== FLOOD) throw new Error(`lost flood responses ${prefix}: ${count}/${FLOOD}`);
    }
    helper.stdin.write("quit q\n");
    const code = await Promise.race([exited, wait(5_000).then(() => "timeout")]);
    if (code !== 0) throw new Error(`output queue helper exit ${code}`);
  } finally {
    if (helper.exitCode === null) helper.kill();
  }
}

/**
 * S1: the swallow window is 10 s, and the press that ended the session is
 * swallowed until its release regardless of elapsed time. The hook path itself
 * needs real input, so this checks the shared timing predicate in dry run.
 */
async function swallowSmoke() {
  const helper = spawn("native/bin/mouse-hook.exe", ["--dry-run"], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const output = createInterface({ input: helper.stdout });
  const responses = new Map();
  const waiters = [];
  let readyResolve = null;
  const ready = new Promise((resolve) => {
    readyResolve = resolve;
  });
  output.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.type === "ready") {
      readyResolve?.(message);
      return;
    }
    if (message.type !== "response") return;
    responses.set(message.id, message);
    for (const waiter of [...waiters]) {
      if (waiter.id === message.id) {
        waiters.splice(waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  });
  const exited = new Promise((resolve) => helper.once("exit", (code) => resolve(code)));
  const waitResponse = (id) =>
    new Promise((resolve, reject) => {
      if (responses.has(id)) {
        resolve(responses.get(id));
        return;
      }
      const waiter = { id, resolve, timer: setTimeout(() => reject(new Error(`timed out waiting for ${id}`)), 3_000) };
      waiters.push(waiter);
    });
  try {
    const readyMessage = await Promise.race([
      ready,
      new Promise((resolve) => setTimeout(() => resolve("timeout"), 3_000)),
    ]);
    if (readyMessage === "timeout" || readyMessage.dryRun !== true) {
      throw new Error("helper did not start in dry-run mode");
    }
    const cases = [
      // Past the old 2 s limit but inside the new 10 s window.
      ["s1", 1000, 4000, 0, true],
      ["s2", 1000, 11000, 0, true],
      ["s3", 1000, 11001, 0, false],
      // The press that ended the session never times out while held.
      ["s4", 1000, 1000000, 1, true],
      // No press recorded is never owed.
      ["s5", 0, 1000000, 1, false],
    ];
    for (const [id, pressedAt, now, untilRelease] of cases) {
      helper.stdin.write(`swallowtest ${id} ${pressedAt} ${now} ${untilRelease}\n`);
    }
    for (const [id, , , , expected] of cases) {
      const response = await waitResponse(id);
      if (!response.ok || response.owed !== expected) {
        throw new Error(`swallowtest ${id} expected owed=${expected}, got ${JSON.stringify(response)}`);
      }
    }
    helper.stdin.write("quit q\n");
    await waitResponse("q");
    const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("timeout"), 3_000))]);
    if (code !== 0) throw new Error(`swallow helper exit ${code}`);
  } finally {
    if (helper.exitCode === null) helper.kill();
  }
}
