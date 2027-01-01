import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { UtilityProcess } from "electron";
import { IconService } from "../src/main/icon-service";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeWorker extends EventEmitter {
  pid: number | undefined = 4321;
  stderr = new EventEmitter();
  messages: Record<string, unknown>[] = [];
  killed = false;
  private readonly handler: (worker: FakeWorker, message: Record<string, unknown>) => void;

  constructor(handler: (worker: FakeWorker, message: Record<string, unknown>) => void) {
    super();
    this.handler = handler;
    queueMicrotask(() => this.emit("spawn"));
  }

  postMessage(message: Record<string, unknown>): void {
    this.messages.push(message);
    this.handler(this, message);
  }

  kill(): boolean {
    this.killed = true;
    this.pid = undefined;
    return true;
  }
}

function asProcess(worker: FakeWorker): UtilityProcess {
  return worker as unknown as UtilityProcess;
}

test("IconService coalesces concurrent loads, caches in memory and stops idle workers", async () => {
  let factoryCalls = 0;
  const workers: FakeWorker[] = [];
  const service = new IconService({
    cacheFile: "unused.json",
    shellIcon: async () => undefined,
    idleStopMs: 25,
    spawnWorker: () => {
      factoryCalls += 1;
      const worker = new FakeWorker((self, message) => {
        if (message.type !== "extract") return;
        queueMicrotask(() =>
          self.emit("message", {
            type: "result",
            id: message.id,
            url: "data:image/png;base64,AAAA",
          }),
        );
      });
      workers.push(worker);
      return asProcess(worker);
    },
  });
  try {
    const [first, second] = await Promise.all([
      service.load("C:\\Apps\\One.exe"),
      service.load("C:\\Apps\\One.exe"),
    ]);
    assert.equal(first, "data:image/png;base64,AAAA");
    assert.equal(second, first);
    assert.equal(factoryCalls, 1);
    assert.equal(workers[0].messages.filter((message) => message.type === "extract").length, 1);
    assert.equal(service.peek("C:\\Apps\\One.exe"), first);
    assert.equal(await service.load("C:\\Apps\\One.exe"), first);
    assert.equal(workers[0].messages.length, 1, "memory cache skips the worker");

    await sleep(60);
    assert.equal(workers[0].killed, true, "idle worker is stopped to release memory");

    assert.equal(await service.load("C:\\Apps\\Two.exe"), first);
    assert.equal(factoryCalls, 2, "next load starts a fresh worker");
  } finally {
    service.dispose();
  }
});

test("IconService uses shell fallback, stores it back and remembers failures", async () => {
  let extractCount = 0;
  let missingFails = true;
  const workers: FakeWorker[] = [];
  const fallbackUrl = "data:image/png;base64,FALLBACK";
  const service = new IconService({
    cacheFile: "unused.json",
    shellIcon: async () => fallbackUrl,
    failureTtlMs: 30,
    spawnWorker: () => {
      const worker = new FakeWorker((self, message) => {
        if (message.type !== "extract") return;
        extractCount += 1;
        const filePath = String(message.filePath);
        if (filePath.endsWith("fallback.exe")) {
          queueMicrotask(() =>
            self.emit("message", {
              type: "result",
              id: message.id,
              fallbackSource: "C:\\Apps\\fallback.exe",
              fallbackKey: "a".repeat(40),
            }),
          );
        } else if (filePath.endsWith("missing.exe") && missingFails) {
          queueMicrotask(() => self.emit("message", { type: "result", id: message.id }));
        } else {
          queueMicrotask(() =>
            self.emit("message", {
              type: "result",
              id: message.id,
              url: "data:image/png;base64,OK",
            }),
          );
        }
      });
      workers.push(worker);
      return asProcess(worker);
    },
  });
  try {
    assert.equal(await service.load("C:\\Apps\\fallback.exe"), fallbackUrl);
    assert.deepEqual(
      workers[0].messages.find((message) => message.type === "store"),
      { type: "store", key: "a".repeat(40), url: fallbackUrl },
    );
    assert.equal(extractCount, 1);

    assert.equal(await service.load("C:\\Apps\\missing.exe"), undefined);
    assert.equal(extractCount, 2);
    assert.equal(await service.load("C:\\Apps\\missing.exe"), undefined);
    assert.equal(extractCount, 2, "a recent failure returns without another extract");

    missingFails = false;
    await sleep(80);
    assert.equal(await service.load("C:\\Apps\\missing.exe"), "data:image/png;base64,OK");
    assert.equal(extractCount, 3, "failure expires after its TTL");
  } finally {
    service.dispose();
  }
});

test("IconService restarts a timed-out worker without negative caching", async () => {
  let extractCount = 0;
  const workers: FakeWorker[] = [];
  const service = new IconService({
    cacheFile: "unused.json",
    shellIcon: async () => undefined,
    workerTimeoutMs: 25,
    spawnWorker: () => {
      const worker = new FakeWorker((_self, message) => {
        if (message.type === "extract") extractCount += 1;
      });
      workers.push(worker);
      return asProcess(worker);
    },
  });
  try {
    const [first, second] = await Promise.all([
      service.load("C:\\Apps\\stuck.exe"),
      service.load("C:\\Apps\\queued.exe"),
    ]);
    assert.deepEqual([first, second], [undefined, undefined]);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].killed, true, "timed-out worker is killed");
    assert.equal(extractCount, 2);

    // A timeout is not negative-cached: the next load starts a fresh worker.
    assert.equal(await service.load("C:\\Apps\\stuck.exe"), undefined);
    assert.equal(workers.length, 2);
    assert.equal(workers[1].killed, true);
    assert.equal(extractCount, 3);

    const pending = service.load("C:\\Apps\\pending.exe");
    await sleep(5);
    service.dispose();
    assert.equal(await pending, undefined);
    assert.equal(workers.length, 3);
    assert.equal(workers[2].killed, true);
  } finally {
    service.dispose();
  }
});
