import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ClockGuard, defaultConfig } from "../dist/esm/index.js";
import type { ClockConfig } from "../dist/esm/index.js";

import { FakeClock, SeededRandom } from "./harness.ts";

const config = (overrides: Partial<ClockConfig> = {}): ClockConfig => ({
  ...defaultConfig.clock,
  ...overrides,
});

const kinds = (findings: readonly { kind: string }[]): string[] =>
  findings.map((finding) => finding.kind);

describe("ClockGuard", () => {
  it("accepts normal client timestamps without findings", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config(), clock.now);
    guard.sample(0);

    for (let i = 0; i < 100; i += 1) {
      clock.advance(33);
      const result = guard.sample(clock.value);
      assert.deepEqual(kinds(result.findings), [], `sample ${i}`);
    }

    assert.equal(guard.snapshot().anomalyStreak, 0);
    assert.ok(Math.abs(guard.snapshot().ratio - 1) < 1e-9);
  });

  it("tolerates bounded jitter without raising a speed anomaly", () => {
    const clock = new FakeClock();
    const random = new SeededRandom(42);
    const guard = new ClockGuard(config({ speedTolerance: 0.08 }), clock.now);
    guard.sample(0);

    for (let i = 0; i < 200; i += 1) {
      const serverDelta = 33;
      clock.advance(serverDelta);
      const clientTs = clock.value + random.symmetric(4);
      const result = guard.sample(clientTs);
      assert.equal(
        result.findings.filter((f) => f.kind === "speed").length,
        0,
        `unexpected speed finding at sample ${i}`,
      );
    }
  });

  it("detects a sustained 2x clock speed-up", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config({ minSpeedSamples: 3 }), clock.now);
    let clientTs = 0;
    guard.sample(clientTs);

    const found: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      clock.advance(100);
      clientTs += 200; // client thinks twice as much time passed
      found.push(...kinds(guard.sample(clientTs).findings));
    }

    assert.ok(found.includes("speed"), `expected speed finding, saw ${found.join(",")}`);
    assert.ok(guard.snapshot().ratio > 1.5);
  });

  it("detects a frozen client clock", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config({ freezeSamples: 3 }), clock.now);
    guard.sample(1000);

    const found: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      clock.advance(33);
      found.push(...kinds(guard.sample(1000).findings));
    }

    assert.ok(found.includes("freeze"));
  });

  it("flags a client clock moving backwards and resynchronises", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config(), clock.now);
    guard.sample(5_000);
    clock.advance(33);
    const backwards = guard.sample(1_000);
    assert.ok(kinds(backwards.findings).includes("backwards"));

    clock.advance(33);
    const recovered = guard.sample(1_033);
    assert.equal(
      recovered.findings.filter((f) => f.kind === "backwards").length,
      0,
    );
  });

  it("reports a persistent offset as clock skew, not speed", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config({ maxSkewMs: 500 }), clock.now);
    const offset = 5_000;
    guard.sample(clock.value + offset);

    const found: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      clock.advance(50);
      found.push(...kinds(guard.sample(clock.value + offset).findings));
    }

    assert.ok(found.includes("skew"), `expected skew, saw ${found.join(",")}`);
    assert.ok(!found.includes("speed"));
  });

  it("uses RTT to correct the offset estimate", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config(), clock.now);
    guard.observeRtt(100);
    clock.advance(10);
    guard.sample(clock.value + 500);
    clock.advance(50);
    guard.sample(clock.value + 500);

    // A 500ms client offset with a 100ms RTT is corrected to 500 + 50ms.
    assert.ok(Math.abs(guard.snapshot().offsetMs - 550) < 60);
  });

  it("ignores non-finite timestamps", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config(), clock.now);
    const result = guard.sample(Number.NaN);
    assert.deepEqual(result.findings, []);
    assert.equal(guard.snapshot().samples, 0);
  });

  it("reset clears derived statistics", () => {
    const clock = new FakeClock();
    const guard = new ClockGuard(config(), clock.now);
    guard.sample(0);
    clock.advance(100);
    guard.sample(2_000);
    guard.reset();
    assert.equal(guard.snapshot().samples, 0);
    assert.equal(guard.snapshot().ratio, 1);
  });
});
