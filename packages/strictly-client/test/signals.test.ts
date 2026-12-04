import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  FrameSignal,
  InputSignal,
  TamperSignal,
  VisibilitySignal,
} from "../dist/esm/index.js";
import type { SignalDraft } from "../dist/esm/index.js";

import { makeEnv } from "./harness.ts";

const codes = (drafts: SignalDraft[]): string[] => drafts.map((draft) => draft.code);

describe("VisibilitySignal", () => {
  it("emits hide/visible transitions and accumulates hidden time", () => {
    const { window, document, clock } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new VisibilitySignal({
      window,
      document,
      now: clock.now,
      emit: (draft) => drafts.push(draft),
    });

    signal.start();
    assert.equal(signal.running, true);

    document.setHidden(true);
    clock.advance(1_500);
    document.setHidden(false);

    assert.deepEqual(codes(drafts), ["visibility.hidden", "visibility.visible"]);
    assert.equal(signal.state.hiddenTotalMs, 1_500);
    assert.equal(signal.state.hideCount, 1);

    signal.stop();
    signal.stop();
    assert.equal(signal.running, false);
  });

  it("reports focus transitions", () => {
    const { window, document } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new VisibilitySignal({ window, document, emit: (draft) => drafts.push(draft) });
    signal.start();

    window.emit("blur");
    window.emit("focus");
    window.emit("pagehide");

    assert.deepEqual(codes(drafts), ["focus.lost", "focus.gained", "page.hide"]);
    assert.equal(signal.state.focused, true);
    signal.stop();
  });

  it("folds an in-progress hidden stretch into the total on stop", () => {
    const { window, document, clock } = makeEnv();
    const signal = new VisibilitySignal({ window, document, now: clock.now });
    signal.start();
    document.setHidden(true);
    clock.advance(900);
    signal.stop();
    assert.equal(signal.state.hiddenTotalMs, 900);
    assert.equal(signal.state.hiddenSince, null);
  });

  it("works with no DOM at all", () => {
    const signal = new VisibilitySignal({ window: null, document: null });
    assert.doesNotThrow(() => signal.start());
    assert.doesNotThrow(() => signal.stop());
    assert.equal(signal.state.hidden, false);
  });
});

describe("InputSignal", () => {
  it("flags untrusted events", () => {
    const { window, document } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new InputSignal({ window, document, emit: (draft) => drafts.push(draft) });
    signal.start();

    window.emit("keydown", { isTrusted: false, key: "a" });
    window.emit("click", { isTrusted: false, detail: 0 });

    assert.deepEqual(codes(drafts), ["input.untrusted_event", "input.synthetic_click"]);
    assert.equal(signal.stats.syntheticEvents, 2);
    signal.stop();
  });

  it("detects impossibly uniform key cadence", () => {
    const { window, document, clock } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new InputSignal({
      window,
      document,
      now: clock.now,
      minSamples: 8,
      uniformCvThreshold: 0.05,
      emit: (draft) => drafts.push(draft),
    });
    signal.start();

    for (let i = 0; i < 10; i += 1) {
      clock.advance(100);
      window.emit("keydown", { key: "w" });
      clock.advance(100);
      window.emit("keyup", { key: "w" });
    }

    assert.ok(codes(drafts).includes("input.uniform_cadence"));
    const uniform = drafts.find((draft) => draft.code === "input.uniform_cadence");
    assert.ok(Number(uniform?.detail?.["cv"] ?? 1) < 0.05);
    signal.stop();
  });

  it("does not flag human-ish jittery cadence", () => {
    const { window, document, clock } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new InputSignal({
      window,
      document,
      now: clock.now,
      minSamples: 6,
      emit: (draft) => drafts.push(draft),
    });
    signal.start();

    const intervals = [40, 220, 90, 310, 60, 180, 120];
    for (const interval of intervals) {
      clock.advance(interval);
      window.emit("keydown", { key: "a" });
    }

    assert.ok(!codes(drafts).includes("input.uniform_cadence"));
    signal.stop();
  });

  it("flags impossible chords", () => {
    const { window, document } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new InputSignal({
      window,
      document,
      maxChord: 3,
      emit: (draft) => drafts.push(draft),
    });
    signal.start();

    for (const key of ["a", "b", "c", "d"]) window.emit("keydown", { key });
    assert.ok(codes(drafts).includes("input.impossible_chord"));
    assert.equal(signal.stats.maxChordSeen, 4);
    signal.stop();
  });

  it("flags perfectly straight pointer paths", () => {
    const { window, document } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new InputSignal({
      window,
      document,
      minSamples: 10,
      emit: (draft) => drafts.push(draft),
    });
    signal.start();

    for (let i = 0; i < 20; i += 1) {
      window.emit("pointermove", { clientX: i * 10, clientY: i * 5 });
    }

    assert.ok(codes(drafts).includes("input.straight_pointer"));
    signal.stop();
  });

  it("reset clears statistics without detaching", () => {
    const { window, document } = makeEnv();
    const signal = new InputSignal({ window, document });
    signal.start();
    window.emit("keydown", { key: "a" });
    signal.reset();
    assert.equal(signal.stats.keyEvents, 0);
    assert.equal(signal.stats.maxChordSeen, 0);
    signal.stop();
  });
});

describe("FrameSignal", () => {
  it("reports stalls but respects the report cooldown", () => {
    const { window, document, clock } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new FrameSignal({
      window,
      document,
      now: clock.now,
      stallThresholdMs: 100,
      reportCooldownMs: 1_000,
      emit: (draft) => drafts.push(draft),
    });
    signal.start();

    signal.sample(0);
    clock.advance(500);
    signal.sample(500);
    clock.advance(500);
    signal.sample(1_000);
    clock.advance(2_000);
    signal.sample(3_000);

    const stalls = drafts.filter((draft) => draft.code === "frame.stall");
    assert.equal(stalls.length, 2);
    assert.equal(signal.stats.stalls, 3);
    signal.stop();
  });

  it("ignores stalls while the document is hidden", () => {
    const { window, document, clock } = makeEnv();
    const drafts: SignalDraft[] = [];
    const signal = new FrameSignal({ window, document, now: clock.now, emit: (d) => drafts.push(d) });
    signal.start();

    document.hidden = true;
    signal.sample(0);
    clock.advance(1_000);
    signal.sample(1_000);
    assert.deepEqual(codes(drafts), []);
    signal.stop();
  });

  it("detects clock regressions", () => {
    const { window, document } = makeEnv();
    const drafts: SignalDraft[] = [];
    let now = 1_000;
    const signal = new FrameSignal({
      window,
      document,
      now: () => now,
      emit: (draft) => drafts.push(draft),
    });
    signal.start();
    signal.sample(0);
    now = 500;
    signal.sample(16);
    assert.ok(codes(drafts).includes("frame.clock_regression"));
    assert.equal(signal.stats.clockRegressions, 1);
    signal.stop();
  });

  it("stops itself after maxFrames", () => {
    const { window, document, clock } = makeEnv();
    const signal = new FrameSignal({ window, document, now: clock.now, maxFrames: 2 });
    signal.start();
    signal.sample(0);
    clock.advance(16);
    signal.sample(16);
    assert.equal(signal.running, false);
  });
});

describe("TamperSignal", () => {
  it("is clean with untouched globals", () => {
    const { window, document } = makeEnv();
    const signal = new TamperSignal({
      window,
      document,
      checkDevtools: false,
      functionNames: [],
    });
    const report = signal.check();
    assert.equal(report.clean, true);
  });

  it("flags replaced native globals", () => {
    const { window, document } = makeEnv();
    const original = (globalThis as Record<string, unknown>)["structuredClone"];
    (globalThis as Record<string, unknown>)["structuredClone"] = function replaced() {
      return null;
    };
    try {
      const signal = new TamperSignal({
        window,
        document,
        checkDevtools: false,
        functionNames: ["structuredClone"],
      });
      const report = signal.check();
      assert.equal(report.clean, false);
      assert.ok(report.drafts.some((draft) => draft.code === "tamper.native_replaced"));
    } finally {
      (globalThis as Record<string, unknown>)["structuredClone"] = original;
    }
  });

  it("emits developer-tools viewport hints when enabled", () => {
    const { window, document } = makeEnv();
    window.outerWidth = 1600;
    window.innerWidth = 1200;
    const signal = new TamperSignal({
      window,
      document,
      checkDevtools: true,
      devtoolsThresholdPx: 100,
    });
    const report = signal.check();
    assert.ok(report.drafts.some((draft) => draft.code === "tamper.devtools_hint"));
  });

  it("start/stop manages its timer", () => {
    const { window, document } = makeEnv();
    const signal = new TamperSignal({ window, document, intervalMs: 1_000 });
    signal.start();
    assert.equal(signal.running, true);
    signal.stop();
    assert.equal(signal.running, false);
  });
});
