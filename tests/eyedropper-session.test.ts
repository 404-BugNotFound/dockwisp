import assert from "node:assert/strict";
import test from "node:test";
import { EyedropperSessionTracker, type EyedropperHelperPort } from "../src/core/eyedropper-session";

type StartResult = { cursor: boolean; already: boolean } | null;

class FakeHelper implements EyedropperHelperPort {
  running = true;
  starts: number[] = [];
  stops: Array<number | undefined> = [];
  restores = 0;
  /** What the next start resolves to; a function may throw or hang. */
  nextStart: (session: number) => Promise<StartResult> = async () => ({ cursor: true, already: false });

  startEyedropper(_zoom: number, _timeoutMs: number, session: number): Promise<StartResult> {
    this.starts.push(session);
    return this.nextStart(session);
  }

  async stopEyedropper(session?: number): Promise<void> {
    this.stops.push(session);
  }

  restoreCursorsAfterCrash(): void {
    this.restores += 1;
  }
}

test("each start gets its own session id and only its events are accepted", async () => {
  const helper = new FakeHelper();
  const tracker = new EyedropperSessionTracker<string>(helper);
  assert.ok(await tracker.start("first", 10, 60_000));
  const first = helper.starts[0];
  assert.equal(tracker.accept({ event: "frame", session: first }), "first");
  assert.equal(tracker.take(), "first");

  assert.ok(await tracker.start("second", 10, 60_000));
  const second = helper.starts[1];
  assert.notEqual(second, first);
  // A late "end" of the first session must not end the second one.
  assert.equal(tracker.accept({ event: "end", session: first }), null);
  assert.equal(tracker.accept({ event: "pick", session: first }), null);
  assert.equal(tracker.active, true);
  assert.equal(tracker.accept({ event: "end", session: second }), "second");
  // An older helper build without ids is still accepted.
  assert.equal(tracker.accept({ event: "frame" }), "second");
  assert.deepEqual(helper.stops, []);
});

test("a start that times out or throws is stopped by its id", async () => {
  const helper = new FakeHelper();
  const tracker = new EyedropperSessionTracker<string>(helper);
  helper.nextStart = async () => {
    throw new Error("mouse helper eyedropper timed out");
  };
  assert.equal(await tracker.start("late", 10, 60_000), null);
  assert.equal(tracker.active, false);
  assert.deepEqual(helper.stops, [helper.starts[0]]);

  helper.nextStart = async () => null; // refused / unknown command
  assert.equal(await tracker.start("refused", 10, 60_000), null);
  assert.deepEqual(helper.stops, [helper.starts[0], helper.starts[1]]);
});

test("a start that resolves after a newer start does not take over", async () => {
  const helper = new FakeHelper();
  const tracker = new EyedropperSessionTracker<string>(helper);
  let release: (value: StartResult) => void = () => undefined;
  helper.nextStart = () => new Promise((resolve) => (release = resolve));
  const slow = tracker.start("slow", 10, 60_000);
  helper.nextStart = async () => ({ cursor: true, already: false });
  // The caller stopped the slow one (it never answered) and started again.
  tracker.take();
  assert.ok(await tracker.start("fresh", 10, 60_000));
  release({ cursor: true, already: false });
  assert.equal(await slow, null);
  assert.deepEqual(helper.stops, [helper.starts[0]]);
  assert.equal(tracker.currentId, helper.starts[1]);
  assert.equal(tracker.accept({ event: "frame", session: helper.starts[1] }), "fresh");
});

test("frames or picks with no session stop the helper session once", async () => {
  const helper = new FakeHelper();
  const tracker = new EyedropperSessionTracker<string>(helper);
  assert.equal(tracker.accept({ event: "frame", session: 7 }), null);
  assert.equal(tracker.accept({ event: "frame", session: 7 }), null);
  assert.equal(tracker.accept({ event: "pick", session: 7 }), null);
  assert.deepEqual(helper.stops, [7]);
  // An end with no session needs no stop.
  assert.equal(tracker.accept({ event: "end", session: 8 }), null);
  assert.deepEqual(helper.stops, [7]);
  // Without an id the stop ends whatever runs.
  assert.equal(tracker.accept({ event: "pick" }), null);
  assert.deepEqual(helper.stops, [7, undefined]);
});

test("no start while the helper is down", async () => {
  const helper = new FakeHelper();
  helper.running = false;
  const tracker = new EyedropperSessionTracker<string>(helper);
  assert.equal(await tracker.start("x", 10, 60_000), null);
  assert.deepEqual(helper.starts, []);
  assert.deepEqual(helper.stops, []);
});

test("helper exit restores the cursors with or without a session", async () => {
  const helper = new FakeHelper();
  const tracker = new EyedropperSessionTracker<string>(helper);
  // B1 state: Electron dropped the session, the helper may still have the pipette.
  assert.equal(tracker.helperExited(), null);
  assert.equal(helper.restores, 1);

  assert.ok(await tracker.start("live", 10, 60_000));
  assert.equal(tracker.helperExited(), "live");
  assert.equal(helper.restores, 2);
  assert.equal(tracker.active, false);
});
