import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NonceCache, SequenceGuard, defaultConfig, nonceFingerprint } from "../dist/esm/index.js";
import type { SequenceConfig } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

const config = (overrides: Partial<SequenceConfig> = {}): SequenceConfig => ({
  ...defaultConfig.sequence,
  ...overrides,
});

describe("SequenceGuard", () => {
  it("accepts monotonically increasing sequences", () => {
    const guard = new SequenceGuard(config());
    for (let seq = 0; seq < 50; seq += 1) {
      assert.equal(guard.check("move", seq).status, "accept");
    }
    assert.equal(guard.snapshot()[0]?.watermark, 49);
  });

  it("rejects duplicates and backwards sequences", () => {
    const guard = new SequenceGuard(config());
    guard.check("move", 10);
    assert.equal(guard.check("move", 10).status, "duplicate");
    guard.check("move", 12);
    assert.equal(guard.check("move", 11).status, "accept"); // in-window reorder
    assert.equal(guard.check("move", 11).status, "duplicate");
    assert.equal(guard.check("move", 10).status, "duplicate");
  });

  it("rejects out-of-window sequences after a large jump", () => {
    const guard = new SequenceGuard(config({ replayWindowBits: 8 }));
    guard.check("move", 0);
    guard.check("move", 1_000);
    const result = guard.check("move", 500);
    assert.equal(result.status, "out_of_window");
    assert.equal(result.watermark, 1_000);
  });

  it("tracks streams independently", () => {
    const guard = new SequenceGuard(config());
    guard.check("move", 5);
    guard.check("chat", 1);
    assert.equal(guard.check("chat", 2).status, "accept");
    assert.equal(guard.check("move", 6).status, "accept");
    assert.equal(guard.snapshot().length, 2);
  });

  it("rejects everything non-increasing in strict mode", () => {
    const guard = new SequenceGuard(config({ strictMonotonic: true }));
    guard.check("move", 5);
    assert.equal(guard.check("move", 6).status, "accept");
    assert.equal(guard.check("move", 4).status, "backwards");
    assert.equal(guard.check("move", 5).status, "backwards");
  });

  it("classifies malformed sequence numbers as invalid", () => {
    const guard = new SequenceGuard(config());
    assert.equal(guard.check("move", -1).status, "invalid");
    assert.equal(guard.check("move", 1.5).status, "invalid");
    assert.equal(guard.check("move", Number.NaN).status, "invalid");
    assert.equal(guard.check("move", Number.MAX_SAFE_INTEGER + 2).status, "invalid");
  });

  it("resets a single stream or all streams", () => {
    const guard = new SequenceGuard(config());
    guard.check("a", 1);
    guard.check("b", 1);
    guard.reset("a");
    assert.equal(guard.snapshot().length, 1);
    guard.reset();
    assert.equal(guard.snapshot().length, 0);
  });

  it("counts reordered and replayed messages", () => {
    const guard = new SequenceGuard(config());
    guard.check("move", 5);
    guard.check("move", 3); // reordered
    guard.check("move", 4); // reordered
    guard.check("move", 5); // duplicate
    const snapshot = guard.snapshot()[0];
    assert.equal(snapshot?.reordered, 2);
    assert.equal(snapshot?.replays, 1);
  });
});

describe("NonceCache", () => {
  it("accepts a nonce once and reports reuse afterwards", () => {
    const clock = new FakeClock();
    const cache = new NonceCache(16, 1_000, clock.now);
    assert.equal(cache.claim("abc"), "new");
    assert.equal(cache.claim("abc"), "reuse");
    assert.equal(cache.claim("def"), "new");
  });

  it("forgets nonces after the TTL", () => {
    const clock = new FakeClock();
    const cache = new NonceCache(16, 1_000, clock.now);
    cache.claim("abc");
    clock.advance(999);
    assert.equal(cache.claim("abc"), "reuse");
    clock.advance(2_000);
    assert.equal(cache.claim("abc"), "new");
  });

  it("evicts oldest entries and never exceeds its capacity", () => {
    const clock = new FakeClock();
    const cache = new NonceCache(3, 1_000_000, clock.now);
    for (const nonce of ["a", "b", "c", "d", "e"]) {
      cache.claim(nonce);
      assert.ok(cache.size <= 3);
    }
    // "a" and "b" were evicted, so they read as new again.
    assert.equal(cache.claim("a"), "new");
    assert.equal(cache.claim("e"), "reuse");
  });

  it("fingerprints nonces without exposing them", () => {
    assert.match(nonceFingerprint("secret"), /^[0-9a-f]{8}$/);
    assert.equal(nonceFingerprint("secret"), nonceFingerprint("secret"));
    assert.notEqual(nonceFingerprint("secret"), nonceFingerprint("Secret"));
  });
});
