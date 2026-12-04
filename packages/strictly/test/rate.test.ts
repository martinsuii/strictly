import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RateGuard, TokenBucket, defaultConfig } from "../dist/esm/index.js";
import type { RateConfig } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

const config = (overrides: Partial<RateConfig> = {}): RateConfig => ({
  ...defaultConfig.rate,
  ...overrides,
});

describe("TokenBucket", () => {
  it("allows a burst up to capacity then refuses", () => {
    const bucket = new TokenBucket({ capacity: 3, refillPerSecond: 1 }, 0);
    assert.equal(bucket.consume(1, 0).ok, true);
    assert.equal(bucket.consume(1, 0).ok, true);
    assert.equal(bucket.consume(1, 0).ok, true);
    const refused = bucket.consume(1, 0);
    assert.equal(refused.ok, false);
    assert.equal(refused.available, 0);
  });

  it("refills lazily from elapsed milliseconds", () => {
    const bucket = new TokenBucket({ capacity: 10, refillPerSecond: 10 }, 0);
    for (let i = 0; i < 10; i += 1) bucket.consume(1, 0);
    assert.equal(bucket.consume(1, 0).ok, false);
    assert.equal(bucket.consume(1, 500).ok, true); // 500ms → 5 tokens
    assert.equal(bucket.consume(1, 1_000).ok, true);
  });

  it("never refills beyond capacity", () => {
    const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 100 }, 0);
    assert.equal(bucket.available(60_000), 2);
  });

  it("reports a retry delay when refused", () => {
    const bucket = new TokenBucket({ capacity: 1, refillPerSecond: 2 }, 0);
    bucket.consume(1, 0);
    const refused = bucket.consume(1, 0);
    assert.equal(refused.ok, false);
    assert.equal(refused.retryAfterMs, 500);
  });

  it("is all-or-nothing for large costs", () => {
    const bucket = new TokenBucket({ capacity: 10, refillPerSecond: 1 }, 0);
    assert.equal(bucket.consume(11, 0).ok, false);
    assert.equal(bucket.available(0), 10);
  });
});

describe("RateGuard", () => {
  it("limits per action class independently", () => {
    const clock = new FakeClock();
    const guard = new RateGuard(
      config({
        buckets: {
          chat: { capacity: 1, refillPerSecond: 0 },
          move: { capacity: 2, refillPerSecond: 0 },
        },
      }),
      clock.now,
    );

    assert.equal(guard.consume("chat").allowed, true);
    assert.equal(guard.consume("chat").allowed, false);
    assert.equal(guard.consume("move").allowed, true);
    assert.equal(guard.consume("move").allowed, true);
    assert.equal(guard.consume("move").allowed, false);
  });

  it("falls back to the default bucket for unknown actions", () => {
    const clock = new FakeClock();
    const guard = new RateGuard(
      config({ buckets: {}, defaultBucket: { capacity: 1, refillPerSecond: 0 } }),
      clock.now,
    );
    assert.equal(guard.consume("mystery").allowed, true);
    assert.equal(guard.consume("mystery").allowed, false);
  });

  it("charges the byte bucket independently of message count", () => {
    const clock = new FakeClock();
    const guard = new RateGuard(
      config({
        buckets: { move: { capacity: 100, refillPerSecond: 0 } },
        byteBucket: { capacity: 100, refillPerSecond: 0 },
      }),
      clock.now,
    );

    assert.equal(guard.consume("move", 60).allowed, true);
    const refused = guard.consume("move", 60);
    assert.equal(refused.allowed, false);
    assert.equal(refused.byteDecision?.ok, false);
    assert.ok(refused.retryAfterMs >= 0);
  });

  it("recovers after time passes", () => {
    const clock = new FakeClock();
    const guard = new RateGuard(
      config({ buckets: { move: { capacity: 1, refillPerSecond: 1 } } }),
      clock.now,
    );
    assert.equal(guard.consume("move").allowed, true);
    assert.equal(guard.consume("move").allowed, false);
    clock.advance(1_000);
    assert.equal(guard.consume("move").allowed, true);
  });

  it("snapshots only instantiated buckets", () => {
    const clock = new FakeClock();
    const guard = new RateGuard(config(), clock.now);
    guard.consume("chat");
    const snapshot = guard.snapshot();
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0]?.key, "chat");
  });
});
